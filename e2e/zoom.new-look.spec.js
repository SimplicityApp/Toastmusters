import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';
import { closeSheetWithEscape } from './support/sheet.js';
import { expectQuickCountUpSize } from './support/countUpSize.js';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

// Design B, the redesigned panel (plan 13), behind the new_look flag. Plain
// browser, Zoom SDK absent: what is proven here is the layout and the flow,
// not the video (that is e2e/zoom-client/new-look.md).

const PRODUCTION_TODAY = { new_look: true, pro: false, sounds: true };

async function session(page, flags, entitlement = { plan: 'free' }) {
  // Design B is opt-in until January 30: this device tried it.
  if (flags.new_look) await chooseNewLook(page);
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-new-look', entitlement, flags } })
  );
}

async function openPanel(page, { flags = PRODUCTION_TODAY, width = 400, entitlement } = {}) {
  await page.setViewportSize({ width, height: 860 });
  await session(page, flags, entitlement);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
}

const noSidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// #160: one footer in both looks. Three equal columns, left to right: Feedback,
// the Pro slot, Buy me a coffee. Each label in full, on one line.
async function expectStackedFooter(page, proLabel) {
  const footer = page.locator('footer');
  await expect(footer).toBeVisible();
  const columns = footer.getByRole('button');
  await expect(columns).toHaveCount(3);
  await expect(columns.nth(0)).toContainText('Feedback');
  await expect(columns.nth(1)).toContainText(proLabel);
  await expect(columns.nth(2)).toContainText('Buy me a coffee');

  const boxes = await columns.evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().toJSON()));
  // Left to right, side by side, and the same width.
  expect(boxes[0].x).toBeLessThan(boxes[1].x);
  expect(boxes[1].x).toBeLessThan(boxes[2].x);
  const widths = boxes.map((box) => box.width);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
  const viewport = await page.evaluate(() => document.documentElement.clientWidth);
  for (const box of boxes) expect(box.x + box.width).toBeLessThanOrEqual(viewport + 0.5);

  // Each label's text sits on one line: every visible piece of it shares one top.
  const lineCounts = await columns.evaluateAll((buttons) =>
    buttons.map((button) => {
      const tops = new Set();
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim() || node.parentElement.closest('.sr-only')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top));
      }
      return tops.size;
    })
  );
  expect(lineCounts).toEqual([1, 1, 1]);
  expect(await noSidewaysScroll(page)).toBe(true);
}

test('with new_look off, the panel is the one shipped today', async ({ page }) => {
  await session(page, { new_look: false, pro: false, sounds: true });
  await page.goto('/zoom/');
  await expect(page.getByRole('button', { name: 'START' })).toBeVisible();
  await expect(page.locator('footer')).toBeVisible();
  await expect(page.getByTestId('timer-card')).toHaveCount(0);
});

for (const width of [360, 400]) {
  test(`the classic look's footer fits ${width}px: Feedback, Pro coming soon, Buy me a coffee`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await session(page, { new_look: false, pro: false, sounds: true });
    await page.goto('/zoom/');
    await expect(page.getByRole('button', { name: 'START' })).toBeVisible();
    await expectStackedFooter(page, 'Pro coming soon');
  });

  test(`fits ${width}px: one top row, the three-column footer, nothing scrolls sideways`, async ({ page }) => {
    await openPanel(page, { width });
    const nav = page.getByRole('navigation', { name: 'Sections' });
    await expect(nav.getByRole('button')).toHaveText(['Agenda', 'Timer', 'Report', 'Poll']);
    await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();
    // #160: the Pro chip moved to the footer's middle column.
    await expect(page.getByRole('button', { name: /pro.*coming soon/i })).toHaveCount(1);
    await expect(page.locator('footer').getByRole('button', { name: /pro.*coming soon/i })).toBeVisible();
    await expectStackedFooter(page, 'Pro coming soon');

    // The switch and the menu share one line.
    const boxes = await Promise.all([
      nav.boundingBox(),
      page.getByRole('button', { name: 'More', exact: true }).boundingBox(),
    ]);
    const tops = boxes.map((box) => Math.round(box.y + box.height / 2));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
    expect(await noSidewaysScroll(page)).toBe(true);

    // Start sits high: above the fold of a short laptop panel.
    const start = await page.getByRole('button', { name: 'Start' }).boundingBox();
    expect(start.y + start.height).toBeLessThan(560);
  });
}

test('a speech from start to finish lands in the report', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: "Who's speaking? Not on the agenda. Pick a speaker" }).click();
  // With nobody loaded the name labels the timer as it is typed (#168).
  await page.getByRole('textbox', { name: 'Type a name, or pick one' }).fill('Priya');
  await expect(page.getByRole('button', { name: 'Speaker: Priya. Not on the agenda. Change speaker' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00', { timeout: 4000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Report' }).click();
  await expect(page.getByText('Priya').first()).toBeVisible();
});

// Seen in the Zoom client on 2026-11-19: after Finish, a tab switch put the
// speaker who had just finished back on the card (Start then timed them again),
// and the idle card kept a role's old times after a rules edit. The tab switch
// waits for the other tab to render: a Timer click before it does never unmounts
// the Timer tab, which is the whole point here.
async function switchTabsAndBack(page) {
  const sections = page.getByRole('navigation', { name: 'Sections' });
  await sections.getByRole('button', { name: 'Agenda' }).click();
  // The heading shows with or without rows: Enter only labels the timer when nothing is loaded (#168).
  await expect(page.getByRole('heading', { name: "Today's agenda" })).toBeVisible();
  await sections.getByRole('button', { name: 'Timer' }).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();
}

// The chip's name carries the agenda status between these two ends (#168).
const nobodyChip = (page) => page.getByRole('button', { name: /^Who's speaking\?.*Pick a speaker$/ });

async function nameSpeaker(page, name) {
  await nobodyChip(page).click();
  await page.getByRole('textbox', { name: 'Type a name, or pick one' }).fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: new RegExp(`^Speaker: ${name}\\..*Change speaker$`) })).toBeVisible();
}

test('after Finish, a tab switch leaves the card on nobody and the rules line follows an edit', async ({ page }) => {
  await openPanel(page);
  const nobody = nobodyChip(page);
  await nameSpeaker(page, 'Priya');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00', { timeout: 4000 });
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(nobody).toBeVisible();

  await switchTabsAndBack(page);
  await expect(nobody).toBeVisible();

  // Standard Speech's green moves from 5:00 to 4:30: the idle card shows it before any Start.
  await expect(page.getByText('Green 5:00 · Yellow 6:00 · Red 7:00')).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Roles & timing rules' }).click();
  const sheet = page.getByRole('dialog', { name: 'Roles & timing rules' });
  await sheet.getByRole('button', { name: /^Standard Speech/ }).click();
  await sheet.getByLabel('Green').fill('4:30');
  await sheet.getByLabel('Green').blur();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Green 4:30 · Yellow 6:00 · Red 7:00')).toBeVisible();
});

test('after Reset, a tab switch leaves the card on nobody', async ({ page }) => {
  await openPanel(page);
  await nameSpeaker(page, 'Priya');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00', { timeout: 4000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(nobodyChip(page)).toBeVisible();

  await switchTabsAndBack(page);
  await expect(nobodyChip(page)).toBeVisible();
});

test('the role list shows thresholds and changes the rules line', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: /Timing role/ }).click();
  const list = page.getByRole('listbox', { name: 'Timing role' });
  await expect(list.getByRole('option', { name: /Ice Breaker/ })).toContainText('4:00 · 5:00 · 6:00');
  await list.getByRole('option', { name: /Ice Breaker/ }).click();
  await expect(page.getByText('Green 4:00 · Yellow 5:00 · Red 6:00')).toBeVisible();
});

test('each Look & sound row opens only its own sheet', async ({ page }) => {
  await openPanel(page);
  for (const [row, title] of [
    ['On your video', 'On your video'],
    ['Cards', 'Cards'],
    ['Sounds', 'Sounds'],
    ['Between speeches', 'Between speeches'],
  ]) {
    await page.getByRole('button', { name: new RegExp(`^${row}`) }).click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await closeSheetWithEscape(page, page.getByRole('dialog', { name: title }));
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  // Sounds stay locked with the pre-launch line while pro is off.
  await page.getByRole('button', { name: /^Sounds/ }).click();
  await expect(page.getByRole('dialog', { name: 'Sounds' })).toContainText('Hold tight! Sounds are coming soon.');
});

test('the count-up chip hides its controls until pointed at', async ({ page }) => {
  await openPanel(page);
  // The fade sits on the cluster that holds − / + / eye.
  const controls = page.getByRole('button', { name: 'Make the count-up larger' }).locator('..');
  await page.mouse.move(5, 5);
  await expect(controls).toHaveCSS('opacity', '0');
  await page.getByRole('button', { name: 'Drag to place the count-up participants see on your video' }).hover();
  await expect(controls).toHaveCSS('opacity', '1');
});

test('the count-up reaches its largest size in three presses, and a button at its limit is off (#335)', async ({ page }) => {
  await openPanel(page);
  await expectQuickCountUpSize(page);
});

// 2026-11-16 Zoom run (NL-04): with the chip at the bottom right, over the
// card's status line, the status line covered − / +, and the eye hung outside
// the panel. Playwright's click fails on a covered button, so a plain click
// proves the fix. Dropped on the status line's height, wherever the clock
// puts it (centred since 2026-12-07), so the buttons on the chip's left sit
// over its text.
test('over the status line at the right of the preview the chip\'s buttons still take clicks and stay in the panel', async ({ page }) => {
  await openPanel(page);
  const chip = page.getByRole('button', { name: 'Drag to place the count-up participants see on your video' });
  const preview = await page.getByTestId('video-preview').boundingBox();
  const status = await page.getByTestId('timer-status').boundingBox();
  const start = await chip.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(preview.x + preview.width * 0.85, status.y + status.height / 2, { steps: 5 });
  await page.mouse.up();

  const scale = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_overlay_time_readout') || '{}').scale ?? null);
  const before = await scale();
  await chip.hover();
  // The buttons have to sit over the status line, or the clicks prove nothing.
  const [plus, line] = await Promise.all([
    page.getByRole('button', { name: 'Make the count-up larger' }).boundingBox(),
    page.getByTestId('timer-status').boundingBox(),
  ]);
  const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlaps(plus, line)).toBe(true);
  await page.getByRole('button', { name: 'Make the count-up larger' }).click();
  await expect.poll(scale).not.toBe(before);

  const eye = await page.getByRole('button', { name: 'Hide the count-up from your video' }).boundingBox();
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  expect(eye.x + eye.width).toBeLessThanOrEqual(width);

  // 2026-11-17 Zoom rerun: the status line's text showed through the chip's
  // translucent buttons there. They are near-opaque now.
  const alpha = await page
    .getByRole('button', { name: 'Make the count-up larger' })
    .evaluate((el) => {
      const match = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
      const parts = match ? match[1].split(/[ ,/]+/).filter(Boolean) : [];
      return parts.length === 4 ? Number(parts[3]) : 1;
    });
  expect(alpha).toBeGreaterThanOrEqual(0.85);
});

// 2026-12-07: with the count-up chip on the preview, the clock and its status
// line sat at the bottom of the preview instead of in the middle.
test('the clock and its status line sit in the middle of the preview, idle and running', async ({ page }) => {
  await openPanel(page);
  await expect(page.getByRole('button', { name: 'Drag to place the count-up participants see on your video' })).toBeVisible();
  const offCentre = async () => {
    const [frame, clock, status] = await Promise.all([
      page.getByTestId('video-preview').boundingBox(),
      page.getByTestId('timer-display').boundingBox(),
      page.getByTestId('timer-status').boundingBox(),
    ]);
    const block = (clock.y + status.y + status.height) / 2;
    return Math.abs(block - (frame.y + frame.height / 2));
  };
  expect(await offCentre(), 'idle').toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(await offCentre(), 'running').toBeLessThanOrEqual(1);
});

// 2026-11-17 Zoom run: dropped at the preview's right edge, the chip hung off
// the panel. The video keeps the count-up inside the frame; so does the preview.
test('the count-up chip stays inside the preview when dropped past its edge', async ({ page }) => {
  await openPanel(page, { width: 340 });
  const chip = page.getByRole('button', { name: 'Drag to place the count-up participants see on your video' });
  const preview = page.getByTestId('video-preview');
  const frame = await preview.boundingBox();
  const start = await chip.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width + 30, frame.y - 30, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(1, 1);
  const box = await chip.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(frame.y - 0.5);
});

// A club member with Pro released, so the club's badge is on the preview. The
// club follows the account (#167): the session names it and GET /api/club
// answers with it.
const CLUB_STATE = {
  ver: 1,
  club: { id: 'club-1', name: 'Claude Test Club' },
  kit: { name: 'Claude Test Club', logoUrl: null, primaryColor: '#0f766e', showOnCards: true, showOnReports: true },
  presets: null,
  badge: { x: 0.8, y: 0.12, scale: 0.12 },
  timezone: null,
  role: 'admin',
  plan: 'pro',
  entitled: true,
  status: 'active',
  currentPeriodEnd: Date.now() + 200 * 24 * 60 * 60 * 1000,
  cancelAtPeriodEnd: false,
  source: 'club',
};
/** The account's copy from its last open; openPanel's session is 'e2e-new-look'. */
const CLUB = { uid: 'e2e-new-look', lastRefreshAt: Date.now(), ...CLUB_STATE };

// 2026-11-17 Zoom rerun (NL-10): dragged to the far left, the badge ran past
// the preview and the card; at its top-right spot the club's name was cut to
// "Claude Test …". The video keeps it inside the frame, whole.
test('the club badge stays inside the preview, with its whole name, at either edge', async ({ page }) => {
  await page.addInitScript((club) => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    localStorage.setItem('toastmaster_club', JSON.stringify(club));
  }, CLUB);
  await page.route('**/api/club', (route) => route.fulfill({ json: CLUB_STATE }));
  // 340px: about the width Zoom's side panel gives the app.
  await openPanel(page, {
    width: 340,
    flags: { new_look: true, pro: true, sounds: true },
    entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'club', club: CLUB_STATE.club },
  });
  const handle = page.getByRole('button', { name: "Drag to place your club's badge on your video" });
  const anchor = handle.locator('..');
  await expect(anchor).toBeVisible();
  const whole = () => anchor.getByText('Claude Test Club').evaluate((el) => el.scrollWidth <= el.clientWidth);
  const inside = async () => {
    const [box, frame] = await Promise.all([anchor.boundingBox(), page.getByTestId('video-preview').boundingBox()]);
    return (
      box.x >= frame.x - 0.5 &&
      box.y >= frame.y - 0.5 &&
      box.x + box.width <= frame.x + frame.width + 0.5 &&
      box.y + box.height <= frame.y + frame.height + 0.5
    );
  };
  expect(await whole()).toBe(true);
  expect(await inside()).toBe(true);

  const frame = await page.getByTestId('video-preview').boundingBox();
  for (const [fx, fy] of [[0.99, 0.01], [0.01, 0.99]]) {
    const from = await handle.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * fx, frame.y + frame.height * fy, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(1, 1);
    expect(await whole(), `name whole at ${fx}, ${fy}`).toBe(true);
    expect(await inside(), `inside the preview at ${fx}, ${fy}`).toBe(true);
  }
});

test('the ⋯ menu holds the timer tools and Pro once it is released; feedback moved to the footer', async ({ page }) => {
  await openPanel(page, { flags: { new_look: true, pro: true, sounds: true } });
  await expect(page.locator('footer').getByRole('button', { name: /upgrade to pro/i })).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'More' });
  await expect(menu).toContainText('Your plan');
  for (const item of ['Join my club with a code', 'Roles & timing rules', 'Clear the timer from my video', 'How-to videos']) {
    await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  }
  await expect(menu.getByRole('menuitem', { name: 'Send feedback' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Rate the app' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

for (const width of [360, 400]) {
  test(`at ${width}px the footer's Feedback opens a menu with Send feedback and Rate the app`, async ({ page }) => {
    await openPanel(page, { width, flags: { new_look: true, pro: true, sounds: true } });
    await expectStackedFooter(page, 'Upgrade to Pro');
    await page.locator('footer').getByRole('button', { name: /feedback/i }).click();
    const send = page.getByRole('menuitem', { name: 'Send feedback' });
    const rate = page.getByRole('menuitem', { name: 'Rate the app' });
    await expect(send).toBeVisible();
    await expect(rate).toBeVisible();
    // It opens above the footer, inside the panel.
    const [sendBox, rateBox, footerBox] = await Promise.all([
      send.boundingBox(),
      rate.boundingBox(),
      page.locator('footer').boundingBox(),
    ]);
    for (const box of [sendBox, rateBox]) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(footerBox.y + 0.5);
    }
    await page.keyboard.press('Escape');
    await expect(send).toHaveCount(0);

    await page.locator('footer').getByRole('button', { name: /feedback/i }).click();
    await page.getByRole('menuitem', { name: 'Send feedback' }).click();
    await expect(page.getByRole('heading', { name: 'Send Us Feedback' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Rate the app' })).toHaveCount(0);
  });
}

// ── Phase 2: Agenda, Report, Roles & timing rules ─────────────────────────

const tab = (page, name) => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });

test('agenda: paste one per line, pick the missing role, then time from the agenda', async ({ page }) => {
  await openPanel(page);
  await tab(page, 'Agenda').click();
  await expect(page.getByText('No speakers yet')).toBeVisible();
  await page.getByRole('button', { name: 'Paste your agenda' }).click();
  // One box and one reader (#111): nothing to pick before pasting.
  await expect(page.getByRole('tab')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Agenda text' }).fill('Ana (Ice Breaker)\nAlex (Table Topics)');
  await expect(page.getByRole('dialog', { name: 'Paste agenda' }).getByRole('status')).toContainText('Found 2 speakers. 1 needs a role');
  await page.getByRole('button', { name: 'Add 2 speakers' }).click();

  const list = page.getByRole('list', { name: 'Agenda' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('1 row needs a role', { exact: false })).toBeVisible();
  // A row that needs a role is not loaded onto the timer.
  await page.getByRole('button', { name: 'Alex: pick a role first' }).click();
  await expect(page.getByTestId('timer-card')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Pick a role for Alex' }).selectOption('Table Topics Speech');
  await expect(page.getByText('1 row needs a role', { exact: false })).toHaveCount(0);

  await page.getByRole('button', { name: 'Put Ana on the timer' }).click();
  await expect(page.getByRole('button', { name: 'Speaker: Ana. On the agenda · 1 of 2. Change speaker' })).toBeVisible();
  await expect(page.getByTestId('up-next')).toContainText('Alex');
});

test('agenda: a pasted table of roles fills the agenda', async ({ page }) => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../demo-agenda-easyspeak.txt', import.meta.url), 'utf8');
  await openPanel(page);
  await tab(page, 'Agenda').click();
  await page.getByRole('button', { name: 'Paste your agenda' }).click();
  await page.getByRole('textbox', { name: 'Agenda text' }).fill(text);
  await expect(page.getByRole('dialog', { name: 'Paste agenda' }).getByRole('status')).toContainText(/Found \d+ speakers\. \d+ need a role: you pick it after import\. 5 left out: the timer does not time those roles\./);
  await page.getByRole('button', { name: /^Add \d+ speakers?$/ }).click();
  expect(await page.getByRole('list', { name: 'Agenda' }).getByRole('listitem').count()).toBeGreaterThan(2);
  expect(await noSidewaysScroll(page)).toBe(true);
});

test('agenda: Pro reads a paste no format matched with AI, from the sheet, and adds it after the review (#111)', async ({ page }) => {
  await page.route('**/api/agenda/import', (route) =>
    route.fulfill({
      json: {
        items: [
          { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
          { name: 'Raj Patel', role: null, roleText: 'Word of the day' },
        ],
        via: 'ai',
        provider: 'workers-ai',
      },
    })
  );
  await openPanel(page, {
    width: 360,
    flags: { new_look: true, pro: true, sounds: true, agenda_ai: true },
    entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
  });
  await tab(page, 'Agenda').click();
  await page.getByRole('button', { name: 'Paste your agenda' }).click();
  const sheet = page.getByRole('dialog', { name: 'Paste agenda' });
  await expect(sheet.getByRole('button', { name: 'Upload a photo or file' })).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Agenda text' }).fill('6:40 PM  Speech 1 by John Smith, 5 to 7 minutes\n7:05 PM  Word of the day: Raj Patel');
  await expect(sheet.getByRole('status')).toHaveText("We don't recognise this format.");
  expect(await noSidewaysScroll(page)).toBe(true);

  await sheet.getByRole('button', { name: 'Read with AI' }).click();
  await expect(sheet.getByRole('list', { name: 'Speakers found' }).getByRole('listitem')).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Add 2 speakers' }).click();

  await expect(page.getByRole('list', { name: 'Agenda' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('1 row needs a role', { exact: false })).toBeVisible();
  expect(await noSidewaysScroll(page)).toBe(true);
});

test('report: empty, then a speech to copy; the rules sheet edits a role', async ({ page, context, browserName }) => {
  // Headless Chromium refuses a clipboard write without these permissions. WebKit has no such
  // permissions (granting them throws) and, like Safari, lets the click itself write.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPanel(page);
  await tab(page, 'Report').click();
  await expect(page.getByText('No speeches timed yet')).toBeVisible();
  await page.getByRole('button', { name: 'Go to the timer' }).click();

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00', { timeout: 4000 });
  await page.getByRole('button', { name: 'Finish' }).click();
  await tab(page, 'Report').click();
  await expect(page.getByRole('list', { name: 'Speeches timed' }).getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Copy report' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Roles & timing rules' }).click();
  const sheet = page.getByRole('dialog', { name: 'Roles & timing rules' });
  // The Save footer reaches the sheet's bottom edge: no role row shows under it.
  const footer = sheet.getByRole('button', { name: 'Save' }).locator('..');
  const [footerBox, sheetBox] = await Promise.all([footer.boundingBox(), sheet.boundingBox()]);
  expect(Math.abs(footerBox.y + footerBox.height - (sheetBox.y + sheetBox.height))).toBeLessThanOrEqual(1);
  await sheet.getByRole('button', { name: /^Ice Breaker/ }).click();
  await sheet.getByLabel('Green').fill('3:30');
  await sheet.getByLabel('Green').blur();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  await tab(page, 'Timer').click();
  await page.getByRole('button', { name: /Timing role/ }).click();
  await expect(page.getByRole('option', { name: /Ice Breaker/ })).toContainText('3:30 · 5:00 · 6:00');
});

test('the time format changes in the rules sheet, on the Timer tab and in the Agenda tab together (#348)', async ({ page }) => {
  await openPanel(page);
  const expectFormat = async (block, format, green) => {
    const other = format === 'seconds' ? 'min:sec' : 'seconds';
    await expect(block.getByRole('button', { name: format, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(block.getByRole('button', { name: other, exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(block.getByLabel('Green')).toHaveValue(green);
  };
  const pick = (block, format) => block.getByRole('button', { name: format, exact: true }).click();
  const custom = page.locator('div.rounded-xl').filter({ has: page.getByText('Custom times', { exact: true }) });
  const rules = page.getByRole('dialog', { name: 'Roles & timing rules' });
  const openRules = async () => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Roles & timing rules' }).click();
    await rules.getByRole('button', { name: /^Short Roles/ }).click();
  };
  const pickCustom = async () => {
    await page.getByRole('button', { name: /Timing role/ }).click();
    await page.getByRole('listbox', { name: 'Timing role' }).getByRole('option', { name: /^Custom/ }).click();
  };

  await pickCustom();
  await expectFormat(custom, 'min:sec', '0:30');

  // The sheet tells the tab under it at once, and closing without Save does not take it back.
  await openRules();
  await pick(rules, 'seconds');
  await expectFormat(rules, 'seconds', '30');
  await expectFormat(custom, 'seconds', '30');
  await closeSheetWithEscape(page, rules);
  await expectFormat(custom, 'seconds', '30');

  // The tab tells the sheet.
  await pick(custom, 'min:sec');
  await expectFormat(custom, 'min:sec', '0:30');
  await openRules();
  await expectFormat(rules, 'min:sec', '0:30');
  await pick(rules, 'seconds');
  await closeSheetWithEscape(page, rules);

  // And the Agenda tab's form, both ways.
  await tab(page, 'Agenda').click();
  await page.getByRole('button', { name: 'Add a speaker' }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'Role' }).selectOption('Custom');
  await expectFormat(custom, 'seconds', '30');
  await pick(custom, 'min:sec');
  await expectFormat(custom, 'min:sec', '0:30');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await tab(page, 'Timer').click();
  await pickCustom();
  await expectFormat(custom, 'min:sec', '0:30');

  // Remembered after a reload.
  await pick(custom, 'seconds');
  await page.reload();
  await pickCustom();
  await expectFormat(custom, 'seconds', '30');
});

test('times set for the Custom role stay after another tab was open (#379)', async ({ page }) => {
  await openPanel(page);
  const card = page.getByTestId('timer-card');
  await page.getByRole('button', { name: /Timing role/ }).click();
  await page.getByRole('option', { name: /^Custom/ }).click();
  const times = { Green: '0:15', Yellow: '0:30', Red: '0:45' };
  for (const [label, time] of Object.entries(times)) await page.getByLabel(label, { exact: true }).fill(time);

  await tab(page, 'Report').click();
  await expect(card).toHaveCount(0);
  await tab(page, 'Timer').click();

  for (const [label, time] of Object.entries(times)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(time);
  await expect(card).toContainText('Ready · green at 0:15');
  await card.getByRole('button', { name: 'Start' }).click();
  await expect(card).toContainText('Blue · green at 0:15');
});

// ── Phase 3: Pro, notices, stage ─────────────────────────────────────────

test('the top banner says the new look is in; no announcement strip says it too', async ({ page }) => {
  await openPanel(page);
  await expect(page.getByTestId('new-look-banner')).toContainText('The new look is in.');
  await expect(page.getByText('New look:')).toHaveCount(0);
  await expect(page.getByText('Coming soon:')).toHaveCount(0);
  // Learn more, Revert to old look and the tour: e2e/zoom.new-look.banner.spec.js.
});

test('the footer\'s Upgrade to Pro opens Upgrade as a sheet once Pro is released', async ({ page }) => {
  await openPanel(page, { flags: { new_look: true, pro: true, sounds: true } });
  const upgrade = page.locator('footer').getByRole('button', { name: /upgrade to pro/i });
  await expect(upgrade).toBeVisible();
  await upgrade.click();
  const sheet = page.getByRole('dialog', { name: 'One Pro account for your whole club' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Already on Pro with your club?')).toBeVisible();
  await closeSheetWithEscape(page, sheet);
});

test('the full-screen timer opens from its sheet and names the share', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: /^On your video/ }).click();
  await page.getByRole('radio', { name: /Full-screen timer/ }).click();
  const stage = page.getByTestId('timer-stage');
  await expect(stage).toBeVisible();
  await expect(stage.getByRole('button', { name: 'Share the timer to the meeting' })).toHaveText('Share to the meeting');
  await stage.getByRole('button', { name: 'Close the timer stage' }).click();
  await expect(stage).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'On your video: Timer only' })).toBeVisible();
});
