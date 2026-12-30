import { expect } from '@playwright/test';

const savedScale = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_overlay_time_readout') || '{}').scale ?? null);

/**
 * The count-up's − and + on the preview (#335), the same buttons in both looks:
 * three presses from the default to the largest size, and a button that can go
 * no further is off, while the other still works.
 */
export async function expectQuickCountUpSize(page) {
  const larger = page.getByRole('button', { name: 'Make the count-up larger' });
  const smaller = page.getByRole('button', { name: 'Make the count-up smaller' });
  // The new look shows the buttons only while the chip is pointed at.
  await page.getByRole('button', { name: 'Drag to place the count-up participants see on your video' }).hover();
  await expect(smaller).toBeEnabled();

  for (const size of [0.27, 0.36, 0.45]) {
    await expect(larger).toBeEnabled();
    await larger.click();
    await expect.poll(() => savedScale(page)).toBe(size);
  }
  await expect(larger).toBeDisabled();
  await expect(smaller).toBeEnabled();

  for (const size of [0.36, 0.27, 0.18, 0.09, 0.06]) {
    await expect(smaller).toBeEnabled();
    await smaller.click();
    await expect.poll(() => savedScale(page)).toBe(size);
  }
  await expect(smaller).toBeDisabled();
  await expect(larger).toBeEnabled();
}
