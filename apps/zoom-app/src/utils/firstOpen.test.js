import { describe, it, expect, beforeEach } from 'vitest';
import { FIRST_OPEN_KEY, isFreshDevice, readFreshDevice, resetFirstOpenForTests } from './firstOpen';

/** A Storage-shaped object, for storage the test controls exactly. */
function storageWith(keys, { throws = false } = {}) {
  return {
    get length() {
      if (throws) throw new Error('SecurityError');
      return keys.length;
    },
    key: (i) => keys[i] ?? null,
  };
}

describe('first open on this device', () => {
  beforeEach(() => localStorage.clear());

  it('is fresh when storage holds nothing from this app or PostHog', () => {
    expect(readFreshDevice(storageWith([]))).toBe(true);
    // Someone else's keys say nothing about this app.
    expect(readFreshDevice(storageWith(['zoom_setting', 'other']))).toBe(true);
  });

  it('is not fresh once the app or PostHog has written here', () => {
    expect(readFreshDevice(storageWith(['toastmaster_new_look_last']))).toBe(false);
    expect(readFreshDevice(storageWith(['ph_phc_abc_posthog']))).toBe(false);
  });

  it('answers not fresh when storage cannot be read', () => {
    expect(readFreshDevice(storageWith([], { throws: true }))).toBe(false);
    expect(readFreshDevice(null)).toBe(false);
  });

  it('marks the first open, so the next load is not fresh', () => {
    resetFirstOpenForTests();
    expect(isFreshDevice()).toBe(true);
    expect(localStorage.getItem(FIRST_OPEN_KEY)).toMatch(/^\d+$/);
    resetFirstOpenForTests();
    expect(isFreshDevice()).toBe(false);
  });
});
