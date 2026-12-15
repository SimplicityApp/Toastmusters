import { test, expect } from '@playwright/test';

// The move to the new address (apps/zoom-app/src/utils/settingsMove.js). The
// Worker stamps <meta name="tt-settings-move" content="save|restore"> into the
// shell on the old and new Zoom hosts; the Vite dev server does not, so each
// test stamps it here. The session and the settings-move endpoint are mocked.

const OLD_LOOK = { new_look: false, pro: false, sounds: true };
const RULES = { green: 60, yellow: 90, red: 120, graceAfterRed: 30 };
const COPY = {
  toastmaster_role_rules: JSON.stringify({ 'Club Joke': RULES }),
  toastmaster_agenda: JSON.stringify([
    { id: 'a', name: 'Ada Lovelace', role: 'Club Joke', rules: RULES, completed: false },
  ]),
};

const moveNotice = (page) => page.locator('[data-testid="announcement-banner"][data-announcement-id^="settings-move"]');
const start = (page) => page.getByRole('button', { name: 'START' });
const stored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);

async function stampRole(page, role) {
  await page.route((url) => url.pathname === '/zoom/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<head>', `<head><meta name="tt-settings-move" content="${role}">`);
    await route.fulfill({ response, body });
  });
}

function session(page) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: { identified: true, uid: 'e2e-move', token: 'e2e-token', entitlement: { plan: 'free' }, flags: OLD_LOOK },
    })
  );
}

test.describe('on the new address', () => {
  test('a first open waits for the settings, brings them over, and starts with them', async ({ page }) => {
    await stampRole(page, 'restore');
    await session(page);
    const asks = [];
    let answer;
    const answered = new Promise((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/zoom/settings-move', async (route) => {
      asks.push({ method: route.request().method(), authorization: route.request().headers().authorization });
      await answered;
      await route.fulfill({ json: { copy: { savedAt: 1, settings: COPY } } });
    });

    await page.goto('/zoom/');
    await expect(page.getByTestId('settings-move-screen')).toContainText('Bringing your settings over…');
    await expect(start(page)).toHaveCount(0);

    answer();
    await expect(start(page)).toBeVisible();
    expect(asks).toEqual([{ method: 'GET', authorization: 'Bearer e2e-token' }]);
    expect(JSON.parse(await stored(page, 'toastmaster_agenda'))[0].name).toBe('Ada Lovelace');
    await expect(page.locator('select').first().locator('option', { hasText: 'Club Joke' })).toHaveCount(1);
    await page.getByRole('button', { name: 'AGENDA' }).click();
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible();
    expect(JSON.parse(await stored(page, 'toastmaster_settings_move'))).toMatchObject({ state: 'restored', count: 2 });
    await expect(moveNotice(page)).toHaveCount(0);

    // Once per device: the next open starts at once and asks nothing.
    await page.reload();
    await expect(start(page)).toBeVisible();
    expect(asks).toHaveLength(1);
  });

  test('an account the timer knows, with no copy, hears that its settings may be missing', async ({ page }) => {
    await stampRole(page, 'restore');
    await session(page);
    await page.route('**/api/zoom/settings-move', (route) => route.fulfill({ json: { copy: null, knownAccount: true } }));

    await page.goto('/zoom/');
    await expect(start(page)).toBeVisible();
    await expect(moveNotice(page)).toHaveText('New address: if your timing rules or roles are missing, please set them up again.');

    await moveNotice(page).getByRole('button', { name: 'Dismiss' }).click();
    await expect(moveNotice(page)).toHaveCount(0);
    await page.reload();
    await expect(start(page)).toBeVisible();
    await expect(moveNotice(page)).toHaveCount(0);
  });

  test('a new account with no copy hears nothing', async ({ page }) => {
    await stampRole(page, 'restore');
    await session(page);
    await page.route('**/api/zoom/settings-move', (route) => route.fulfill({ json: { copy: null, knownAccount: false } }));

    await page.goto('/zoom/');
    await expect(start(page)).toBeVisible();
    await expect(moveNotice(page)).toHaveCount(0);
  });

  test('when the copy cannot be read, the app starts anyway and says to set things up again', async ({ page }) => {
    await stampRole(page, 'restore');
    await session(page);
    await page.route('**/api/zoom/settings-move', (route) => route.fulfill({ status: 500, json: { error: 'down' } }));

    await page.goto('/zoom/');
    await expect(start(page)).toBeVisible();
    await expect(moveNotice(page)).toHaveText(
      "New address: your settings couldn't come along. Please set up your timing rules and roles again."
    );
  });
});

test.describe('on the old address', () => {
  test('keeps a copy of the settings on the server, and warns that past reports will not move', async ({ page }) => {
    await stampRole(page, 'save');
    await session(page);
    await page.addInitScript((copy) => {
      for (const [key, value] of Object.entries(copy)) localStorage.setItem(key, value);
      localStorage.setItem('toastmaster_reports', JSON.stringify([{ name: 'Ada Lovelace', role: 'Club Joke', duration: 75 }]));
    }, COPY);
    const saves = [];
    await page.route('**/api/zoom/settings-move', async (route) => {
      saves.push({
        method: route.request().method(),
        authorization: route.request().headers().authorization,
        body: route.request().postDataJSON(),
      });
      await route.fulfill({ json: { saved: true, count: 2 } });
    });

    await page.goto('/zoom/');
    await expect(start(page)).toBeVisible();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].method).toBe('PUT');
    expect(saves[0].authorization).toBe('Bearer e2e-token');
    expect(saves[0].body.settings).toMatchObject(COPY);
    expect(saves[0].body.settings).not.toHaveProperty('toastmaster_reports');

    await expect(moveNotice(page)).toHaveText(
      "Moving soon: past reports won't come to the timer's new address. Copy any you want to keep."
    );
  });
});
