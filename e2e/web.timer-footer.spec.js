import { test, expect } from '@playwright/test';

// The web timer's footer (apps/web/src/components/Footer.jsx). Since #160 it
// has four links, which need about 640px in one row, and the timer's panel is
// at most 480px wide. Unwrapped, the row ran off a 375px phone at both ends,
// cutting "Add to Zoom" and "Buy me a coffee" short and scrolling the page
// sideways. They now wrap two to a row, each label on one line.

const LINKS = ['Add to Zoom', 'Send Us Feedback', 'Leave a Review', 'Buy me a coffee'];

/** Opens the timer at this width and returns each footer link's box, once the web font is in. */
async function footerAt(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/timer/app');
  const links = page.locator('footer').locator('a, button');
  await expect(links).toHaveText(LINKS);
  // Inter arrives with font-display: swap, and every width below depends on it.
  await page.evaluate(() => document.fonts.ready);
  return links.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      // The label's line boxes: 2 or more means it broke.
      const label = document.createRange();
      label.selectNodeContents([...el.childNodes].find((node) => node.nodeType === Node.TEXT_NODE));
      return { left: box.left, right: box.right, top: box.top, lines: label.getClientRects().length };
    }),
  );
}

for (const width of [320, 360, 375, 390, 430, 1280]) {
  test(`at ${width}px no footer link is cut off and every label is on one line`, async ({ page }) => {
    const boxes = await footerAt(page, width);

    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.lines).toBe(1);
    }
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBe(0);
  });
}

// Not asserted below 375px: there the split depends on the font's exact widths.
for (const width of [375, 390, 430, 1280]) {
  test(`at ${width}px the footer is two rows of two`, async ({ page }) => {
    const [add, feedback, review, coffee] = await footerAt(page, width);

    expect(feedback.top).toBe(add.top);
    expect(coffee.top).toBe(review.top);
    expect(review.top).toBeGreaterThan(add.top);
  });
}
