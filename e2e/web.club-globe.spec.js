import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

// The homepage's globe of clubs (#295): apps/web/src/components/ClubsSection.jsx
// and clubGlobe/. The labels are real elements over the canvas, and each one's
// transform-origin is where its marker is, so the tests aim at markers with it.
const clubs = JSON.parse(readFileSync(new URL('../apps/web/src/data/clubs.json', import.meta.url), 'utf8'));

const section = (page) => page.getByRole('region', { name: 'Clubs around the world' });
const stage = (page) => page.getByTestId('club-globe');

async function openGlobe(page) {
  await page.goto('/');
  await section(page).scrollIntoViewIfNeeded();
  // The first load of a dev server compiles the globe's code.
  await expect(stage(page)).toBeAttached({ timeout: 15_000 });
  await section(page).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect.poll(() => labels(page).then((shown) => shown.length)).toBeGreaterThan(0);
}

/** The labels on show: their text, and where their marker is, on the page. */
function labels(page) {
  return stage(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('[data-label]')].filter((label) => label.style.opacity === '1').map((label) => {
      const [left, top] = label.style.transform.match(/-?[\d.]+/g).map(Number);
      const [x, y] = label.style.transformOrigin.match(/-?[\d.]+/g).map(Number);
      return { text: label.innerText, x: box.left + left + x, y: box.top + top + y };
    });
  });
}

/** A marker several clubs share, from the labels on show: how many clubs, where it is, and its label. */
async function shownGroup(page) {
  const group = (await labels(page)).find(({ text }) => /^\d+ clubs/.test(text));
  const [, count, place] = group.text.match(/^(\d+) clubs\s+(.+)/);
  const label = stage(page).locator('[data-label]').filter({ hasText: new RegExp(`^${count} clubs\\s*${place}`) });
  return { ...group, count: Number(count), names: label.locator('li') };
}

/** How far the globe turned in `ms`, in px at a marker. */
async function travel(page, ms = 700) {
  const [before] = await labels(page);
  await page.waitForTimeout(ms);
  const after = (await labels(page)).find((label) => label.text === before.text);
  return after ? after.x - before.x : Infinity;
}

test.describe('the club globe', () => {
  test('loads its code only when the visitor comes near, and moves nothing when it arrives', async ({ page }) => {
    const globeCode = [];
    let letThrough;
    const held = new Promise((resolve) => { letThrough = resolve; });
    await page.route(/clubGlobe\/ClubGlobe/, async (route) => {
      globeCode.push(route.request().url());
      await held;
      await route.continue();
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect(globeCode).toEqual([]);

    await section(page).scrollIntoViewIfNeeded();
    await expect.poll(() => globeCode.length).toBe(1);
    const before = await section(page).boundingBox();
    letThrough();
    await expect(stage(page)).toBeAttached();
    expect((await section(page).boundingBox()).height).toBe(before.height);
  });

  test('turns by itself, east to west like the Earth seen from space, and pauses from its button', async ({ page }) => {
    await openGlobe(page);
    // Places move to the right.
    expect(await travel(page)).toBeGreaterThan(5);

    await page.getByRole('button', { name: 'Pause the globe' }).click();
    await page.mouse.move(5, 300);
    await page.waitForTimeout(1200);
    expect(Math.abs(await travel(page))).toBeLessThan(0.5);

    await page.getByRole('button', { name: 'Turn the globe' }).click();
    await page.mouse.move(5, 300);
    await page.waitForTimeout(500);
    expect(await travel(page)).toBeGreaterThan(5);
  });

  test('waits under the pointer, turns with a drag, and starts again by itself', async ({ page }) => {
    await openGlobe(page);
    const box = await stage(page).boundingBox();
    const [x, y] = [box.x + box.width * 0.3, box.y + box.height * 0.8];
    await page.mouse.move(x, y);
    await page.waitForTimeout(1200);
    expect(Math.abs(await travel(page))).toBeLessThan(0.5);

    const [before] = await labels(page);
    await page.mouse.down();
    await page.mouse.move(x + 20, y, { steps: 2 });
    await page.mouse.move(x + 60, y, { steps: 6 });
    await page.waitForTimeout(100); // held still, so letting go doesn't throw it
    await page.mouse.up();
    await page.waitForTimeout(100);
    const after = (await labels(page)).find((label) => label.text === before.text);
    if (after) expect(after.x).toBeGreaterThan(before.x + 15);
    else expect((await labels(page)).length).toBeGreaterThan(0);

    await page.mouse.move(5, 300);
    await page.waitForTimeout(3000);
    expect(await travel(page)).toBeGreaterThan(5);
  });

  test('is not left in hand by a press that ends outside it', async ({ page }) => {
    await openGlobe(page);
    const box = await stage(page).boundingBox();
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 1, box.y + box.height / 2);
    await page.mouse.up();
    await page.mouse.move(5, 300);
    await page.waitForTimeout(3000);
    expect(await travel(page)).toBeGreaterThan(5);
  });

  test('stands still for reduced motion, with the list open, and still answers the pointer', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openGlobe(page);
    expect(await travel(page, 1000)).toBe(0);
    await expect(section(page).getByRole('button', { name: /the globe/ })).toHaveCount(0);
    await expect(section(page).getByRole('listitem')).toHaveCount(clubs.length);

    // It faces the Americas, where most of the clubs are, and some share a marker.
    const group = await shownGroup(page);
    await expect(group.names).toHaveCount(0);
    await page.mouse.move(group.x, group.y);
    await expect(group.names).toHaveCount(group.count);
    for (const name of await group.names.allTextContents()) expect(clubs.map((club) => club.name)).toContain(name);
    await page.keyboard.press('Escape');
    await expect(group.names).toHaveCount(0);
  });

  test('leaves the list, open, when the browser has no canvas', async ({ page }) => {
    await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
    await page.goto('/');
    await section(page).scrollIntoViewIfNeeded();
    await expect(section(page).getByRole('listitem')).toHaveCount(clubs.length);
    await expect(section(page).getByText(clubs[0].name)).toBeVisible();
    await expect(stage(page)).toHaveCount(0);
  });

  test('keeps the keyboard and screen readers to the list', async ({ page }) => {
    await openGlobe(page);
    await expect(stage(page)).toHaveAttribute('aria-hidden', 'true');
    await expect(stage(page).locator('a, button, [tabindex]')).toHaveCount(0);

    // Moving through the section with the keyboard holds the globe still.
    await section(page).getByRole('link', { name: 'Add, correct or remove your club' }).focus();
    await page.waitForTimeout(1200);
    expect(Math.abs(await travel(page))).toBeLessThan(0.5);

    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Pause the globe' })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(section(page).getByRole('listitem')).toHaveCount(clubs.length);

    // A mouse click there doesn't: the globe would stay still for as long as the click's focus lasts.
    await section(page).getByText(/as a list/).click();
    await page.mouse.move(5, 300);
    await page.waitForTimeout(800);
    expect(await travel(page)).toBeGreaterThan(5);
  });
});

test.describe('the club globe on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('opens a group with a tap, closes it with another, and has room for a thumb', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openGlobe(page);
    const group = await shownGroup(page);
    // 20 px off the marker's middle still counts: a target of more than 44 px, except
    // towards a neighbour, where the nearer marker wins. These groups have theirs to the south.
    await page.touchscreen.tap(group.x - 14, group.y - 14);
    await expect(group.names).toHaveCount(group.count);
    await page.touchscreen.tap(group.x, group.y);
    await expect(group.names).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const control of [page.getByRole('button', { name: 'Pause the globe' }), section(page).getByText(/as a list/), section(page).getByRole('link')]) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
  });

  for (const width of [320, 375]) {
    test(`fits a ${width} px screen, labels included`, async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      await openGlobe(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const box = await stage(page).boundingBox();
      const boxes = await stage(page).locator('[data-label]').evaluateAll((els) => els.filter((el) => el.style.opacity === '1').map((el) => el.getBoundingClientRect().toJSON()));
      for (const label of boxes) {
        expect(label.left).toBeGreaterThanOrEqual(box.x - 1);
        expect(label.right).toBeLessThanOrEqual(box.x + box.width + 1);
      }
    });
  }
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the page still lists every club', async ({ page }) => {
    await page.goto('/');
    const card = page.locator('.static-card', { hasText: 'Timing speeches in clubs around the world' });
    await expect(card.getByRole('listitem')).toHaveCount(clubs.length);
    for (const club of clubs) await expect(card).toContainText(`${club.name}, `);
  });
});
