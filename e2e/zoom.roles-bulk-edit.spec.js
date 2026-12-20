import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

// Bulk edit roles (#241) in a plain browser: today's rules modal and design B's
// rules sheet. The simple format is read on the device; any other text, and an
// upload, go to POST /api/roles/import for Pro. The Worker is stubbed here and
// proven in worker/roles-import.test.js; the real Zoom client (its file dialog,
// a real model) is e2e/zoom-client/roles-bulk-edit.md.

// What the box opens with on a device with no roles of its own (AC-2): every
// role the editor lists, in its order. No line writes a grace: a built-in's
// default grace is its own (0:15 for Custom), and none has been changed.
const DEFAULT_PREFILL = [
  'Short Roles: 0:30 / 0:45 / 1:00',
  'Table Topics Speech: 1:00 / 1:30 / 2:00',
  'Table Topics Evaluation: 0:30 / 0:45 / 1:00',
  'Standard Speech: 5:00 / 6:00 / 7:00',
  'Ice Breaker: 4:00 / 5:00 / 6:00',
  'Speech Evaluation: 2:00 / 2:30 / 3:00',
  'General Evaluation: 3:00 / 4:00 / 5:00',
  'Custom: 0:30 / 0:45 / 1:00',
  '',
].join('\n');

// A meeting guide in no format the app reads: roles and lengths in sentences.
const MEETING_GUIDE = [
  'Our meeting roles',
  'The Ah Counter speaks for 1 to 2 minutes at the end.',
  'Our Grammarian introduces the word of the day.',
  'Prepared speeches run 4 to 6 minutes.',
].join('\n');

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };
const FREE = { plan: 'free', entitled: false };
const AI_RELEASED = { pro: true, roles_ai: true, new_look: false };
const TOKEN = 'e2e-session-token';

// What the Worker answers for MEETING_GUIDE: a role with a range turned into
// three times, a role the text names with no time, and a built-in it retimes.
const AI_ROLES = [
  { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
  { name: 'Grammarian', green: null, yellow: null, red: null },
  { name: 'Standard Speech', green: 240, yellow: 300, red: 360 },
];
const AI_ANSWER = { json: { via: 'ai', roles: AI_ROLES, provider: 'workers-ai', model: 'e2e', ms: 5 } };

/**
 * Stub the Worker for this page: the Zoom session (when an entitlement is
 * given), the roles reader, and a 404 for any other API call, so nothing
 * reaches the dev server. Returns what the page sent to the reader.
 */
async function stubApi(page, { entitlement = null, flags = AI_RELEASED, answer = AI_ANSWER } = {}) {
  const calls = [];
  if (entitlement) {
    await page.route('**/api/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (!pathname.startsWith('/api/')) return route.fallback();
      if (pathname === '/api/zoom/session') {
        return route.fulfill({ json: { identified: true, uid: 'e2e-roles', token: TOKEN, entitlement, flags } });
      }
      return route.fulfill({ status: 404, json: { error: 'Not found' } });
    });
  }
  await page.route('**/api/roles/import', async (route) => {
    const request = route.request();
    calls.push({ headers: request.headers(), contentType: request.headers()['content-type'] || '', body: request.postDataBuffer() });
    await route.fulfill(typeof answer === 'function' ? answer(request) : answer);
  });
  return calls;
}

/** Today's panel: the Live tab's "Edit timing rules" opens the rules modal. */
async function openRules(page) {
  await page.goto('/zoom/');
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
const storedRules = async (page) => (await stored(page, 'toastmaster_role_rules')) ?? {};
const fileParts = (call) => call.body.toString('latin1').match(/name="file"; filename="[^"]*"/g) ?? [];
const upgradeDialog = (page) => page.getByRole('dialog').filter({ has: page.locator('#upgrade-modal-title') });

test('Bulk edit roles sits beside Add role and opens on every role the editor lists, in its order (AC-1, AC-2)', async ({ page }) => {
  await openRules(page);

  // In the same row as Add role.
  const [add, bulk] = await Promise.all([
    page.getByRole('button', { name: 'Add role', exact: true }).boundingBox(),
    page.getByRole('button', { name: 'Bulk edit roles' }).boundingBox(),
  ]);
  expect(Math.abs(add.y + add.height / 2 - (bulk.y + bulk.height / 2))).toBeLessThanOrEqual(2);
  expect(bulk.x).toBeGreaterThan(add.x);

  const dialog = await openBulkEdit(page);
  await expect(box(dialog)).toHaveValue(DEFAULT_PREFILL);
  await expect(dialog.getByRole('status')).toHaveText('8 roles in the format.');
  // The break is timed by its length on the Live tab, not here.
  await expect(box(dialog)).not.toHaveValue(/Take a Break/);
});

test('the pre-filled text applied unchanged says "No changes" and stores nothing (AC-3)', async ({ page }) => {
  const calls = await stubApi(page);
  await openRules(page);
  const keys = ['toastmaster_role_rules', 'toastmaster_role_order', 'toastmaster_hidden_builtin_roles'];
  const before = await Promise.all(keys.map((key) => stored(page, key)));
  const dialog = await openBulkEdit(page);

  await dialog.getByRole('button', { name: 'Review changes' }).click();
  await expect(review(dialog).getByTestId('roles-bulk-summary')).toHaveText('No changes');
  await expect(review(dialog).getByRole('checkbox')).toHaveCount(0);

  await review(dialog).getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeVisible();
  // Nothing went into the draft, so Save has nothing to write.
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  expect(await Promise.all(keys.map((key) => stored(page, key)))).toEqual(before);
  expect(calls).toHaveLength(0);
});

// On Pro with roles_ai on, so the AI read is one click away and a request to
// the Worker could be made: the format is still read on the device (AC-4). With
// no AI on offer, "no request" would prove nothing.
test('Pro, AI released: a simple-format edit is still read on the device, reviewed, applied as unsaved rows and stored only by Save (AC-4, AC-14)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  await expect(dialog.getByRole('button', { name: 'Read it with AI' })).toBeVisible();

  // One time changed, one role added with a range.
  await box(dialog).fill(
    `${DEFAULT_PREFILL.replace('Standard Speech: 5:00', 'Standard Speech: 4:30')}Ah Counter: 1–2 min\n`
  );
  await expect(dialog.getByRole('status')).toHaveText('9 roles in the format.');
  // The AI stays offered for a text in the format; it is the user's to ask for.
  await expect(dialog.getByRole('button', { name: 'Read it with AI' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Upload a photo or file' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Review changes' }).click();
  const found = review(dialog);
  await expect(found.getByTestId('roles-bulk-summary')).toHaveText('1 added · 1 changed · 7 unchanged');
  const added = found.getByRole('list', { name: 'Added' }).getByRole('listitem');
  await expect(added).toHaveCount(1);
  // The range is the built-ins' rule: green at the low end, red at the high end, yellow halfway.
  await expect(added.first()).toContainText('Ah Counter');
  await expect(added.first()).toContainText('1:00 / 1:30 / 2:00 · grace 0:30');
  const changed = found.getByRole('list', { name: 'Changed' }).getByRole('listitem');
  await expect(changed).toHaveCount(1);
  await expect(changed.first()).toContainText('Standard Speech');
  await expect(changed.first()).toContainText('5:00 / 6:00 / 7:00 → 4:30 / 6:00 / 7:00');
  await expect(found.getByRole('list', { name: 'Removed' })).toHaveCount(0);
  await expect(found.getByRole('checkbox', { name: 'Add Ah Counter' })).toBeChecked();
  await expect(found.getByRole('checkbox', { name: 'Change Standard Speech' })).toBeChecked();

  await found.getByRole('button', { name: 'Apply 2 changes' }).click();
  await expect(dialog).toHaveCount(0);

  // In the editor as if typed by hand: a new unsaved row, and nothing stored yet.
  await expect(page.getByPlaceholder('Role name')).toHaveValue('Ah Counter');
  expect(await storedRules(page)).not.toHaveProperty('Ah Counter');

  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  const rules = await storedRules(page);
  expect(rules['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
  expect(rules['Standard Speech']).toMatchObject({ green: 270, yellow: 360, red: 420 });
  expect(await stored(page, 'toastmaster_role_order')).toContain('Ah Counter');
  // Read on the device: not one request to the Worker, with the AI read on offer throughout.
  expect(calls).toHaveLength(0);

  // Opened again, the box holds the saved list, the new role at the end.
  await page.getByRole('link', { name: 'Edit timing rules' }).click();
  const again = await openBulkEdit(page);
  await expect(box(again)).toHaveValue(
    `${DEFAULT_PREFILL.replace('Standard Speech: 5:00', 'Standard Speech: 4:30')}Ah Counter: 1:00 / 1:30 / 2:00\n`
  );
});

test('a line with bad times, a repeated role or a line not in the format stops the review and says why (AC-5, AC-6)', async ({ page }) => {
  await openRules(page);
  const dialog = await openBulkEdit(page);
  const reviewButton = dialog.getByRole('button', { name: 'Review changes' });
  const problems = dialog.getByTestId('roles-bulk-problems');

  for (const [extra, line, text, message] of [
    ['Ah Counter: 2:00 / 1:30 / 2:00\n', 9, 'Ah Counter: 2:00 / 1:30 / 2:00', 'Yellow must be after green.'],
    ['Marathon: 1:00:00 / 2:00:00 / 25:00:00\n', 9, 'Marathon: 1:00:00 / 2:00:00 / 25:00:00', 'A time can be at most 24 hours.'],
    // The same role however it is spelt.
    ['ah-counter: 1:00 / 1:30 / 2:00\nAh Counter: 1:00 / 1:30 / 2:00\n', 10, 'Ah Counter: 1:00 / 1:30 / 2:00', 'Ah Counter is already on line 9.'],
  ]) {
    await box(dialog).fill(DEFAULT_PREFILL + extra);
    await expect(dialog.getByRole('status')).toHaveText('Fix the highlighted lines to go on.');
    await expect(reviewButton).toBeDisabled();
    const item = problems.getByRole('listitem');
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute('data-line', String(line));
    await expect(item).toContainText(`Line ${line}: ${text}`);
    await expect(item).toContainText(message);
  }

  // Mostly the format, one line not: that line is pointed at, with the example.
  await box(dialog).fill(`${DEFAULT_PREFILL}Grammarian 2-3 min\n`);
  await expect(dialog.getByRole('status')).toHaveText('Some lines are not in the format.');
  await expect(problems.getByRole('listitem')).toContainText('Line 9: Grammarian 2-3 min');
  await expect(problems.getByRole('listitem')).toContainText('Not in the format. Write it like: Ah Counter: 1:00 / 1:30 / 2:00');
  await expect(reviewButton).toBeDisabled();
  // Nothing is applied with a line dropped: no AI here, and no way past it but fixing the line.
  await expect(dialog.getByRole('button', { name: 'Read with AI' })).toHaveCount(0);

  await box(dialog).fill(`${DEFAULT_PREFILL}Grammarian: 2-3 min\n`);
  await expect(dialog.getByRole('status')).toHaveText('9 roles in the format.');
  await expect(problems).toHaveCount(0);
  await expect(reviewButton).toBeEnabled();
});

test('a role missing from the text is listed unticked; a ticked removal waits for Save, and Cancel keeps it (AC-7, AC-14)', async ({ page }) => {
  await openRules(page);
  let dialog = await openBulkEdit(page);
  await box(dialog).fill(DEFAULT_PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
  await dialog.getByRole('button', { name: 'Review changes' }).click();

  await expect(review(dialog).getByTestId('roles-bulk-summary')).toHaveText('1 removed · 7 unchanged');
  const removed = review(dialog).getByRole('list', { name: 'Removed' }).getByRole('listitem');
  await expect(removed).toHaveCount(1);
  await expect(removed.first()).toContainText('Ice Breaker');
  await expect(removed.first()).toContainText('Removes the role');
  // Removing a role takes a tick: a partial list does not delete the rest by accident.
  const tick = review(dialog).getByRole('checkbox', { name: 'Remove Ice Breaker' });
  await expect(tick).not.toBeChecked();
  await expect(review(dialog).getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();
  await tick.check();
  await review(dialog).getByRole('button', { name: 'Apply 1 change' }).click();
  await expect(dialog).toHaveCount(0);

  // Gone from the list, but only from the draft: Cancel leaves it where it was.
  const iceBreaker = page.getByRole('heading', { name: 'Ice Breaker', exact: true });
  await expect(iceBreaker).toHaveCount(0);
  expect(await stored(page, 'toastmaster_hidden_builtin_roles')).toBeNull();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  expect(await stored(page, 'toastmaster_hidden_builtin_roles')).toBeNull();

  // Again, and saved: a built-in is hidden, as its Remove button does.
  await page.getByRole('link', { name: 'Edit timing rules' }).click();
  await expect(iceBreaker).toBeVisible();
  dialog = await openBulkEdit(page);
  await expect(box(dialog)).toHaveValue(DEFAULT_PREFILL);
  await box(dialog).fill(DEFAULT_PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
  await dialog.getByRole('button', { name: 'Review changes' }).click();
  await review(dialog).getByRole('checkbox', { name: 'Remove Ice Breaker' }).check();
  await review(dialog).getByRole('button', { name: 'Apply 1 change' }).click();
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  expect(await stored(page, 'toastmaster_hidden_builtin_roles')).toEqual(['Ice Breaker']);
});

test('Pro: AI reads a meeting guide, and its roles go to the same review; one with no time is flagged (AC-8, AC-9)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO });
  await openRules(page);
  const dialog = await openBulkEdit(page);

  // The pre-filled list is in the format, and AI is one link away if it reads it wrong.
  await expect(dialog.getByRole('button', { name: 'Read it with AI' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Upload a photo or file' })).toBeVisible();

  await box(dialog).fill(MEETING_GUIDE);
  await expect(dialog.getByRole('status')).toHaveText("We don't recognise this format.");
  await expect(dialog.getByTestId('roles-bulk-unrecognised')).toContainText('Recommended: AI reads it for you.');
  expect(calls).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Read with AI' }).click();

  const found = review(dialog);
  await expect(found.getByTestId('roles-bulk-summary')).toHaveText('2 added · 1 changed · 7 unchanged');
  const added = found.getByRole('list', { name: 'Added' }).getByRole('listitem');
  await expect(added).toHaveCount(2);
  await expect(added.nth(0)).toContainText('Ah Counter');
  await expect(added.nth(0)).toContainText('1:00 / 1:30 / 2:00 · grace 0:30');
  await expect(added.nth(0)).not.toHaveAttribute('data-check-times', 'true');
  // Named with no time: the Custom defaults, flagged for the user, never times the model guessed.
  await expect(added.nth(1)).toContainText('Grammarian');
  await expect(added.nth(1)).toHaveAttribute('data-check-times', 'true');
  await expect(added.nth(1)).toContainText('Check the times');
  await expect(found.getByRole('list', { name: 'Changed' }).getByRole('listitem')).toContainText(
    '5:00 / 6:00 / 7:00 → 4:00 / 5:00 / 6:00'
  );
  // The AI only adds and changes: the roles the guide never mentions stay.
  await expect(found.getByRole('list', { name: 'Removed' })).toHaveCount(0);

  // What went to the Worker: the text, and the roles on screen for their spelling, on the Zoom session.
  expect(calls).toHaveLength(1);
  expect(calls[0].contentType).toContain('application/json');
  expect(calls[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
  const sent = JSON.parse(calls[0].body.toString('utf8'));
  expect(sent.text).toBe(MEETING_GUIDE);
  expect(sent.roles).toContain('Standard Speech');
  expect(sent.roles).not.toContain('Custom');

  await found.getByRole('button', { name: 'Apply 3 changes' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByPlaceholder('Role name')).toHaveCount(2);
  await expect(page.getByPlaceholder('Role name').nth(0)).toHaveValue('Ah Counter');
  await expect(page.getByPlaceholder('Role name').nth(1)).toHaveValue('Grammarian');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  const rules = await storedRules(page);
  expect(rules['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
  expect(rules.Grammarian).toMatchObject({ green: 30, yellow: 45, red: 60 });
  expect(rules['Standard Speech']).toMatchObject({ green: 240, yellow: 300, red: 360 });
});

for (const [status, error, message] of [
  [502, 'unavailable', "AI reading isn't available right now. Try again later."],
  [429, 'daily_limit', "You've used today's AI reads. Try again tomorrow."],
]) {
  test(`Pro: a failed AI read (${error}) says so, keeps the text and changes nothing (AC-13)`, async ({ page }) => {
    await stubApi(page, { entitlement: PRO, answer: { status, json: { error } } });
    await openRules(page);
    const dialog = await openBulkEdit(page);
    await box(dialog).fill(MEETING_GUIDE);

    await dialog.getByRole('button', { name: 'Read with AI' }).click();

    await expect(dialog.getByRole('alert')).toHaveText(message);
    await expect(box(dialog)).toHaveValue(MEETING_GUIDE);
    await expect(review(dialog)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Read with AI' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder('Role name')).toHaveCount(0);
    const rules = await storedRules(page);
    expect(rules).not.toHaveProperty('Ah Counter');
    expect(rules).not.toHaveProperty('Grammarian');
  });
}

test('Pro: an upload goes through the file dialog; a document the Worker finds in the format comes back as text and goes straight to the review (AC-10)', async ({ page }) => {
  const DOCUMENT_TEXT = 'Ah Counter: 1:00 / 1:30 / 2:00\nStandard Speech: 4:30 / 6:00 / 7:00\n';
  const calls = await stubApi(page, { entitlement: PRO, answer: { json: { via: 'format', text: DOCUMENT_TEXT, provider: null } } });
  await openRules(page);
  const dialog = await openBulkEdit(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a photo or file' }).click();
  const chooser = await chooserPromise;
  const accept = await chooser.element().getAttribute('accept');
  expect(accept.split(',')).toEqual(expect.arrayContaining(['image/*', '.pdf', '.docx', '.xlsx', '.txt']));
  await chooser.setFiles({ name: 'roles.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK\u0003\u0004 e2e') });

  // Straight to the review, as a text pasted in the format would be.
  const found = review(dialog);
  await expect(found.getByTestId('roles-bulk-summary')).toHaveText('1 added · 1 changed · 7 removed');
  // A whole list from a file: still nothing is removed without a tick.
  await expect(found.getByRole('list', { name: 'Removed' }).getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(found.getByRole('button', { name: 'Apply 2 changes' })).toBeEnabled();
  expect(calls).toHaveLength(1);
  expect(calls[0].contentType).toContain('multipart/form-data');
  expect(fileParts(calls[0])).toEqual(['name="file"; filename="roles.docx"']);
  expect(calls[0].body.toString('latin1')).toContain('name="roles"');

  // The document's text is in the box, to edit.
  await found.getByRole('button', { name: 'Back' }).click();
  await expect(box(dialog)).toHaveValue(DOCUMENT_TEXT);
});

test('Pro: a tall photo goes as overlapping bands, and the review says to check each role (AC-10)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  // A portrait picture, taken of the page itself: twice as tall as wide.
  const photo = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 600 } });

  await dialog.getByTestId('roles-file-input').setInputFiles({ name: 'timing-card.png', mimeType: 'image/png', buffer: photo });

  await expect(review(dialog).getByText('Read from a picture: check each one.')).toBeVisible();
  await expect(review(dialog).getByTestId('roles-bulk-summary')).toHaveText('2 added · 1 changed · 7 unchanged');
  // Cut in two as agenda import cuts a tall page, each band a JPEG.
  expect(fileParts(calls[0])).toHaveLength(2);
  expect(calls[0].body.toString('latin1').match(/Content-Type: image\/jpeg/g)).toHaveLength(2);
});

test('Pro: a file the app cannot use says which, sends nothing and changes nothing (AC-11)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO });
  await openRules(page);
  const dialog = await openBulkEdit(page);

  await dialog.getByTestId('roles-file-input').setInputFiles({ name: 'roles.zip', mimeType: 'application/zip', buffer: Buffer.from('PK e2e') });

  await expect(dialog.getByRole('alert')).toHaveText(
    'That kind of file cannot be read. Use a PDF, Word or Excel file, a text file, or a photo.'
  );
  await expect(box(dialog)).toHaveValue(DEFAULT_PREFILL);
  expect(calls).toHaveLength(0);
});

test('free plan, AI released: Read with AI and the upload are locked and open the upgrade; the format still works (AC-16)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: FREE });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  await box(dialog).fill(MEETING_GUIDE);

  await expect(dialog.getByRole('status')).toHaveText("We don't recognise this format.");
  await expect(dialog.getByRole('button', { name: 'Read with AI' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Review changes' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Upload a photo or file (Pro)' })).toBeVisible();
  // The format's own example first, then what Pro adds.
  const note = dialog.getByTestId('roles-bulk-unrecognised');
  await expect(note).toContainText("We don't recognise this format. Write one role per line, like:");
  await expect(note.locator('code')).toHaveText('Ah Counter: 1:00 / 1:30 / 2:00');
  await expect(note).toContainText('With Pro, AI reads a meeting guide, agenda or timing card.');

  await note.getByRole('button', { name: 'See Pro' }).click();
  await expect(upgradeDialog(page)).toBeVisible();
  // One dialog at a time; closing the upgrade brings the text back as it was.
  await expect(dialog).toHaveCount(0);
  await upgradeDialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeVisible();
  await expect(box(dialog)).toHaveValue(MEETING_GUIDE);

  // The locked upload opens the upgrade too, not the file dialog.
  let chose = false;
  page.on('filechooser', () => {
    chose = true;
  });
  await dialog.getByRole('button', { name: 'Upload a photo or file (Pro)' }).click();
  await expect(upgradeDialog(page)).toBeVisible();
  await upgradeDialog(page).getByRole('button', { name: 'Close' }).click();
  expect(chose).toBe(false);

  // The simple format needs no Pro.
  await box(dialog).fill(`${DEFAULT_PREFILL}Ah Counter: 1:00 / 1:30 / 2:00\n`);
  await dialog.getByRole('button', { name: 'Review changes' }).click();
  await expect(review(dialog).getByTestId('roles-bulk-summary')).toHaveText('1 added · 8 unchanged');
  expect(calls).toHaveLength(0);
});

for (const [label, flags] of [
  ['roles_ai off', { pro: true, roles_ai: false, new_look: false }],
  ['pro off', { pro: false, roles_ai: true, new_look: false }],
]) {
  test(`${label}: no AI control shows, even for Pro, and the format works (AC-17)`, async ({ page }) => {
    const calls = await stubApi(page, { entitlement: PRO, flags });
    await openRules(page);
    const dialog = await openBulkEdit(page);
    await expect(dialog).toContainText('Edit it or paste over it.');

    await box(dialog).fill(MEETING_GUIDE);
    await expect(dialog.getByRole('status')).toHaveText("We don't recognise this format.");
    await expect(dialog.getByRole('button', { name: /Read with AI|Read it with AI|See Pro|Upload a photo or file/ })).toHaveCount(0);
    await expect(dialog.getByTestId('roles-bulk-unrecognised')).not.toContainText('AI');

    await box(dialog).fill(`${DEFAULT_PREFILL}Ah Counter: 1:00 / 1:30 / 2:00\n`);
    await expect(dialog.getByRole('button', { name: 'Read it with AI' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Review changes' }).click();
    await review(dialog).getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(page.getByPlaceholder('Role name')).toHaveValue('Ah Counter');
    expect(calls).toHaveLength(0);
  });
}

test.describe('design B', () => {
  test.beforeEach(async ({ page }) => {
    await chooseNewLook(page);
  });

  test('Bulk edit roles opens in place of the rules sheet, and Apply brings the rules sheet back with the change (AC-1, AC-14)', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    const calls = await stubApi(page, { entitlement: FREE, flags: { new_look: true, pro: false, sounds: true } });
    await page.goto('/zoom/');
    await expect(page.getByTestId('timer-card')).toBeVisible();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Roles & timing rules' }).click();
    const rulesSheet = page.getByRole('dialog', { name: 'Roles & timing rules' });
    await expect(rulesSheet).toBeVisible();

    // Beside Add role.
    const [add, bulk] = await Promise.all([
      rulesSheet.getByRole('button', { name: 'Add role', exact: true }).boundingBox(),
      rulesSheet.getByRole('button', { name: 'Bulk edit roles' }).boundingBox(),
    ]);
    expect(Math.abs(add.y + add.height / 2 - (bulk.y + bulk.height / 2))).toBeLessThanOrEqual(2);

    await rulesSheet.getByRole('button', { name: 'Bulk edit roles' }).click();
    const sheet = page.getByRole('dialog', { name: 'Bulk edit roles' });
    await expect(sheet).toBeVisible();
    // Two sheets never stack.
    await expect(rulesSheet).toHaveCount(0);
    await expect(box(sheet)).toHaveValue(DEFAULT_PREFILL);

    await box(sheet).fill(`${DEFAULT_PREFILL}Ah Counter: 1–2 min\n`);
    await sheet.getByRole('button', { name: 'Review changes' }).click();
    await expect(review(sheet).getByTestId('roles-bulk-summary')).toHaveText('1 added · 8 unchanged');
    await review(sheet).getByRole('button', { name: 'Apply 1 change' }).click();

    await expect(sheet).toHaveCount(0);
    await expect(rulesSheet).toBeVisible();
    await expect(rulesSheet.getByRole('button', { name: /^Ah Counter/ })).toContainText('1:00 · 1:30 · 2:00');
    expect(await storedRules(page)).not.toHaveProperty('Ah Counter');

    // Escape closes only the bulk sheet: the rules sheet comes back with the draft.
    await rulesSheet.getByRole('button', { name: 'Bulk edit roles' }).click();
    await expect(box(sheet)).toHaveValue(`${DEFAULT_PREFILL}Ah Counter: 1:00 / 1:30 / 2:00\n`);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(rulesSheet.getByRole('button', { name: /^Ah Counter/ })).toBeVisible();

    await rulesSheet.getByRole('button', { name: 'Save' }).click();
    await expect(rulesSheet).toHaveCount(0);
    expect((await storedRules(page))['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
    expect(calls).toHaveLength(0);
  });
});
