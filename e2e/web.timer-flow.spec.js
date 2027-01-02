import { test, expect } from '@playwright/test';

test('timer basic flow', async ({ page }) => {
  await page.goto('/timer/app');

  // Verify default role is "Standard Speech"
  const roleSelect = page.locator('select');
  await expect(roleSelect).toHaveValue('Standard Speech');

  // Type speaker name
  const nameInput = page.getByPlaceholder('Type speaker name...');
  await nameInput.fill('Test Speaker');

  // Start timer
  await page.getByRole('button', { name: /START/i }).click();

  // Panel auto-minimizes on START — restore it
  await page.getByTitle('Show control panel').click();

  // Wait for timer to begin counting
  await page.waitForTimeout(1500);

  // Verify timer is running (display should no longer read 00:00)
  await expect(page.getByText(/^\d{2}:\d{2}$/)).not.toHaveText('00:00');

  // Stop the timer
  await page.getByRole('button', { name: /STOP/i }).click();
  await expect(page.getByRole('button', { name: /CONTINUE/i })).toBeVisible();

  // Continue the timer
  await page.getByRole('button', { name: /CONTINUE/i }).click();
  // CONTINUE minimizes the panel too, like START — restore it
  await page.getByTitle('Show control panel').click();
  await page.waitForTimeout(500);

  // Finish the speech
  await page.getByRole('button', { name: /FINISH/i }).click();

  // Navigate to the REPORT tab and verify the speaker name appears
  await page.getByRole('button', { name: /REPORT/i }).click();
  await expect(page.getByText('Test Speaker')).toBeVisible();
});

for (const role of ['Custom', 'Ice Breaker']) {
  test(`${role}: FINISH and RESET empty the name field, and the next speech has no name`, async ({ page }) => {
    await page.goto('/timer/app');
    await page.locator('select').selectOption(role);
    const name = page.getByPlaceholder('Type speaker name...');
    const press = (button) => page.getByRole('button', { name: button, exact: true }).click();
    /** A short speech, ended with these buttons. START puts the panel away. */
    const speak = async (...buttons) => {
      await press('START');
      await page.getByTitle('Show control panel').click();
      await expect(page.getByText(/^\d{2}:\d{2}$/)).not.toHaveText('00:00');
      for (const button of buttons) await press(button);
      await expect(page.getByRole('button', { name: 'START', exact: true })).toBeVisible();
    };

    await name.fill('Bob');
    await speak('STOP', 'RESET');
    await expect(name).toHaveValue('');
    await name.fill('Bob');
    await speak('FINISH');
    await expect(name).toHaveValue('');
    await speak('FINISH');
    await expect(name).toHaveValue('');

    const reported = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_reports')).map((report) => report.name));
    expect(reported).toEqual(['Bob', '']);
  });
}
