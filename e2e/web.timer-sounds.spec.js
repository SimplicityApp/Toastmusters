import { test, expect } from '@playwright/test';

// A Pro user with the sounds flag on, a role whose cards change at 1, 2 and 3
// seconds, and the chime already switched on. Every oscillator the page starts
// is recorded, so the test hears what the speaker would.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === '/api/me') {
      return route.fulfill({
        json: {
          uid: 'e2e-sounds',
          entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
          flags: { sounds: true, pro: true },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Quick: { green: 1, yellow: 2, red: 3 } }));
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Quick']));
    localStorage.setItem('toastmaster_sound_settings', JSON.stringify({ cues: true, volume: 0.7 }));
  });
  await page.addInitScript(() => {
    window.__tones = [];
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const osc = create.call(this);
      const set = osc.frequency.setValueAtTime.bind(osc.frequency);
      osc.frequency.setValueAtTime = (value, time) => {
        window.__tones.push(Math.round(value));
        return set(value, time);
      };
      return osc;
    };
  });
});

test('chimes one, two and three notes as the cards change', async ({ page }) => {
  await page.goto('/timer/app');
  await page.locator('select').selectOption('Quick');
  await expect(page.getByRole('button', { name: 'Sounds' })).toBeVisible();

  await page.getByRole('button', { name: /START/i }).click();
  // The panel minimizes on START, which unmounts the tabs; the chime must not
  // depend on them.
  await expect.poll(() => page.evaluate(() => window.__tones.length), { timeout: 6000 }).toBe(12);

  // Fundamentals only (each note also has a quiet octave above).
  const fundamentals = await page.evaluate(() => window.__tones.filter((_, i) => i % 2 === 0));
  expect(fundamentals).toEqual([659, 659, 784, 659, 784, 1047]);
});

test('the voice says the colour at each card instead of chiming', async ({ page }) => {
  // A speechSynthesis that records what it is asked to say: headless browsers
  // may have no voices at all. Patched on the prototype: WebKit can swap the
  // window's instance after an init script has run.
  // Each word "takes" 100 ms, then reports it is done, as a voice does. Red
  // comes 2 s after yellow here, so yellow's two words are both said first.
  await page.addInitScript(() => {
    window.__said = [];
    window.__saidAt = [];
    SpeechSynthesis.prototype.speak = (utterance) => {
      window.__said.push(utterance.text);
      window.__saidAt.push(performance.now());
      setTimeout(() => utterance.onend?.(), 100);
    };
    SpeechSynthesis.prototype.cancel = () => {};
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Quick: { green: 1, yellow: 2, red: 4 } }));
  });
  await page.goto('/timer/app');
  await page.getByRole('button', { name: 'Sounds' }).click();
  await page.getByRole('radio', { name: 'Voice' }).click();
  await expect(page.getByText(/says “green”, “yellow, yellow”, then “red, red, red”/i)).toBeVisible();
  // Picking the voice says a sample.
  await expect.poll(() => page.evaluate(() => window.__said)).toEqual(['Green']);
  await page.getByRole('button', { name: 'Close' }).click();

  await page.locator('select').selectOption('Quick');
  await page.getByRole('button', { name: /START/i }).click();
  await expect
    .poll(() => page.evaluate(() => window.__said), { timeout: 10_000 })
    .toEqual(['Green', 'Green', 'Yellow', 'Yellow', 'Red', 'Red', 'Red']);
  // Half a second after each word (100 ms here) before the next.
  const at = await page.evaluate(() => window.__saidAt);
  for (const [a, b] of [[2, 3], [4, 5], [5, 6]]) expect(at[b] - at[a]).toBeGreaterThanOrEqual(590);
  expect(await page.evaluate(() => window.__tones.length)).toBe(0);
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('toastmaster_sound_settings')))).toMatchObject({
    cueStyle: 'voice',
  });
});

test('the Sounds modal turns the cue off', async ({ page }) => {
  await page.goto('/timer/app');
  await page.getByRole('button', { name: 'Sounds' }).click();
  const chime = page.getByRole('checkbox', { name: /sound when the card changes/i });
  await expect(chime).toBeChecked();
  await chime.uncheck();
  await page.getByRole('button', { name: 'Close' }).click();

  await page.locator('select').selectOption('Quick');
  await page.getByRole('button', { name: /START/i }).click();
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => window.__tones.length)).toBe(0);
});

test('a free user sees Sounds locked, with every control disabled', async ({ page }) => {
  // Registered after beforeEach's route, so it answers /api/me first.
  await page.route('**/api/me*', (route) =>
    route.fulfill({ json: { uid: 'e2e-free', entitlement: { plan: 'free' }, flags: { sounds: true, pro: true } } })
  );
  await page.goto('/timer/app');
  const button = page.getByRole('button', { name: /^Sounds \(locked\)/ });
  await expect(button).toHaveAttribute('title', 'Sounds are a Pro feature. Upgrade to Pro to use them.');

  await button.click();
  await expect(page.getByText('Sounds are a Pro feature.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
  await expect(page.getByRole('slider', { name: 'Volume' })).toBeDisabled();
});

test('a Pro plan is told Sounds are coming while pro is unreleased', async ({ page }) => {
  // The pro flag is the source of truth for Pro in the UI: with it off, a
  // paying user is locked like a free one, and nobody is sold Pro yet.
  await page.route('**/api/me*', (route) =>
    route.fulfill({
      json: {
        uid: 'e2e-pro-dark',
        entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
        flags: { sounds: false, pro: false },
      },
    })
  );
  await page.goto('/timer/app');
  const button = page.getByRole('button', { name: /^Sounds \(locked\)/ });
  await expect(button).toHaveAttribute('title', 'Hold tight! Sounds are coming soon.');

  await button.click();
  await expect(page.getByText('Hold tight! Sounds are coming soon.')).toBeVisible();
  await expect(page.getByText(/sounds are a pro feature/i)).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
});

test('before the launch, a free user is told Sounds are coming', async ({ page }) => {
  // Production until Pro launches: `sounds` released, `pro` not.
  await page.route('**/api/me*', (route) =>
    route.fulfill({ json: { uid: 'e2e-prelaunch', entitlement: { plan: 'free' }, flags: { sounds: true, pro: false } } })
  );
  await page.goto('/timer/app');
  const button = page.getByRole('button', { name: /^Sounds \(locked\)/ });
  await expect(button).toHaveAttribute('title', 'Hold tight! Sounds are coming soon.');

  await button.click();
  await expect(page.getByText('Hold tight! Sounds are coming soon.')).toBeVisible();
  await expect(page.getByText(/sounds are a pro feature/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /upgrade to pro/i })).toHaveCount(0);
});
