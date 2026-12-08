import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

// A Pro user with the sounds flag on and break music already switched on.
// Every oscillator the page starts is counted, so the test hears what the room
// would.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-sounds',
        entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
        flags: { sounds: true, pro: true },
      },
    })
  );
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    localStorage.setItem('toastmaster_sound_settings', JSON.stringify({ music: true, volume: 0.7 }));
  });
  await page.addInitScript(() => {
    window.__tones = 0;
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      window.__tones += 1;
      return create.call(this);
    };
  });
});

const tones = (page) => page.evaluate(() => window.__tones);

test('break music plays while a break runs and stops on STOP', async ({ page }) => {
  await page.goto('/zoom/');
  await expect(page.getByRole('button', { name: 'Sounds' })).toBeVisible();
  await page.locator('select').selectOption('Take a Break');

  await page.getByRole('button', { name: /START/i }).click();
  await expect.poll(() => tones(page)).toBeGreaterThan(4);

  await page.getByRole('button', { name: /STOP/i }).click();
  // Notes already scheduled may still start; after that, nothing new.
  await page.waitForTimeout(600);
  const settled = await tones(page);
  await page.waitForTimeout(1500);
  expect(await tones(page)).toBe(settled);
});

test('no music for a speech', async ({ page }) => {
  await page.goto('/zoom/');
  await page.locator('select').selectOption('Ice Breaker');
  await page.getByRole('button', { name: /START/i }).click();
  await page.waitForTimeout(2000);
  expect(await tones(page)).toBe(0);
});

/** One second of silence as a WAV file: something every browser can play. */
function silentWav(seconds = 1, rate = 8000) {
  const bytes = seconds * rate * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

async function openSounds(page) {
  await page.goto('/zoom/');
  await page.getByRole('button', { name: 'Sounds' }).click();
  await expect(page.getByRole('heading', { name: /Sounds/ })).toBeVisible();
}

test('the voice says the colour, in place of the chime, half a second between the words', async ({ page }) => {
  // A speechSynthesis that records what it is asked to say, and when: headless
  // browsers may have no voices at all. Each word "takes" 300 ms, then reports
  // it is done, as a voice does. Patched on the prototype: WebKit can swap the
  // window's instance after an init script has run.
  await page.addInitScript(() => {
    window.__said = [];
    window.__saidAt = [];
    SpeechSynthesis.prototype.speak = (utterance) => {
      window.__said.push(utterance.text);
      window.__saidAt.push(performance.now());
      setTimeout(() => utterance.onend?.(), 300);
    };
    SpeechSynthesis.prototype.cancel = () => {};
  });
  await openSounds(page);
  await page.getByRole('radio', { name: 'Voice' }).click();
  await expect(page.getByRole('radio', { name: 'Voice' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Play the yellow sound' }).click();
  await expect.poll(() => page.evaluate(() => window.__said)).toEqual(['Green', 'Yellow', 'Yellow']);
  await page.getByRole('button', { name: 'Play the red sound' }).click();
  await expect
    .poll(() => page.evaluate(() => window.__said))
    .toEqual(['Green', 'Yellow', 'Yellow', 'Red', 'Red', 'Red']);
  // Each repeat starts after the word before it (300 ms) and a 500 ms pause.
  const at = await page.evaluate(() => window.__saidAt);
  for (const [a, b] of [[1, 2], [3, 4], [4, 5]]) expect(at[b] - at[a]).toBeGreaterThanOrEqual(790);
  expect(await tones(page)).toBe(0);
});

test('shuffle plays every track in turn, and Next moves on', async ({ page }) => {
  await openSounds(page);
  await page.getByRole('radio', { name: 'Shuffle' }).click();
  await expect(page.getByText('All 7 tracks, built-in and your own, in a random order.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Break music' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Preview music' }).click();
  const now = page.getByText(/^Now: /);
  await expect(now).toBeVisible();
  await expect.poll(() => tones(page)).toBeGreaterThan(2);
  const seen = new Set([await now.textContent()]);
  for (let i = 0; i < 3; i++) {
    const before = await now.textContent();
    await page.getByRole('button', { name: 'Next track' }).click();
    await expect(now).not.toHaveText(before);
    seen.add(await now.textContent());
  }
  expect(seen.size).toBeGreaterThanOrEqual(3);

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Next track' })).toHaveCount(0);
});

test('each built-in track can be picked and previewed', async ({ page }) => {
  await openSounds(page);
  const select = page.getByRole('combobox', { name: 'Break music' });
  await expect(select.locator('option')).toHaveText([
    'Music box',
    'Lounge jazz',
    'Lo-fi chill',
    'Sunny marimba',
    'Calm ambient',
    'Upbeat pop',
    'Garden waltz',
  ]);
  await select.selectOption('Upbeat pop');
  await page.getByRole('button', { name: 'Preview music' }).click();
  await expect.poll(() => tones(page)).toBeGreaterThan(4);
  await page.getByRole('button', { name: 'Stop' }).click();
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('toastmaster_sound_settings')))).toMatchObject({
    track: 'upbeat-pop',
  });
});

test('your own track is kept on this computer, picked, played and removed', async ({ page }) => {
  await page.addInitScript(() => {
    window.__played = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.__played.push(this.src);
      return play.call(this);
    };
  });
  await openSounds(page);
  await page.getByTestId('my-music-input').setInputFiles({
    name: 'Club song.wav',
    mimeType: 'audio/wav',
    buffer: silentWav(),
  });
  const list = page.getByRole('list', { name: 'Your music' });
  await expect(list).toContainText('Club song');
  const select = page.getByRole('combobox', { name: 'Break music' });
  await expect(select.locator('option:checked')).toHaveText('Club song');

  await page.getByRole('button', { name: 'Preview music' }).click();
  await expect.poll(() => page.evaluate(() => window.__played)).toEqual([expect.stringMatching(/^blob:/)]);
  await page.getByRole('button', { name: 'Stop' }).click();

  // Still there after closing the app.
  await page.reload();
  await page.getByRole('button', { name: 'Sounds' }).click();
  await expect(page.getByRole('list', { name: 'Your music' })).toContainText('Club song');

  await page.getByRole('button', { name: 'Remove Club song' }).click();
  await expect(page.getByRole('list', { name: 'Your music' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Break music' }).locator('option:checked')).toHaveText('Music box');
});

test('a file that is not music is refused, and says why', async ({ page }) => {
  await openSounds(page);
  await page.getByTestId('my-music-input').setInputFiles({
    name: 'agenda.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Ana (Ice Breaker)'),
  });
  await expect(page.getByRole('alert')).toHaveText("That file isn't music. Pick an audio file, such as an MP3 or M4A.");
  await expect(page.getByRole('list', { name: 'Your music' })).toHaveCount(0);
});

test('design B says which track a shuffled break is playing, and skips on Next', async ({ page }) => {
  // Design B is opt-in until January 30: this device tried it.
  await chooseNewLook(page);
  // Registered after beforeEach's route, so it answers first.
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-sounds-b',
        entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
        flags: { sounds: true, pro: true, new_look: true },
      },
    })
  );
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('toastmaster_sound_settings') || '{}');
    localStorage.setItem('toastmaster_sound_settings', JSON.stringify({ ...saved, shuffle: true }));
  });
  // Zoom's sidebar on the Mac: about 362 pt, and it cannot be dragged wider.
  await page.setViewportSize({ width: 362, height: 860 });
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await page.getByRole('button', { name: /Timing role/ }).click();
  await page.getByRole('listbox', { name: 'Timing role' }).getByRole('option', { name: /Take a Break/ }).click();
  await page.getByRole('button', { name: 'Start' }).click();

  await expect(page.getByText('Break music', { exact: true })).toBeVisible();
  const track = page.getByTestId('break-music-track');
  await expect(track).toHaveText(/\S/);
  // The whole name shows, not "…" (TS-14 in the real client, 2026-12-07).
  expect(await track.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const before = await track.textContent();
  await page.getByRole('button', { name: 'Next track' }).click();
  await expect(track).not.toHaveText(before);
  expect(await track.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Stop music' }).click();
  await expect(page.getByText('Break music stopped')).toBeVisible();
});
