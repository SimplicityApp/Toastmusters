/**
 * Jump the page's clock forward instead of waiting in real time.
 *
 * Needs `await page.clock.install()` before `page.goto()`. Time then runs as
 * usual; this skips ahead `ms`, runs the timers that came due (the prompts'
 * 2.5 s hold, the poll checks every 5 and 15 s, the Pro tour's start), and
 * waits a moment for what they render and fetch. So a check that something
 * did NOT appear still sees the timer's effect: it isn't checking too early.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} ms
 */
export async function elapse(page, ms) {
  await page.clock.fastForward(ms);
  await page.waitForTimeout(250);
}
