import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('posthog-js', () => ({ default: { init: vi.fn() } }));

// src/test/setup.js mocks this module for every other test; this one is
// about the module itself.
vi.unmock('./posthog');

import posthog from 'posthog-js';
import { initPostHog } from './posthog';

describe('initPostHog (website)', () => {
  beforeEach(() => {
    posthog.init.mockClear();
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_PUBLIC_POSTHOG_HOST', 'https://e.simple-tech.app');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('captures uncaught errors and rejections, not console errors', () => {
    initPostHog();
    expect(posthog.init.mock.calls[0][1].capture_exceptions).toEqual({
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    });
  });

  it('scrubs names, emails and query strings out of an exception before it is sent', () => {
    initPostHog();
    const { before_send: beforeSend } = posthog.init.mock.calls[0][1];
    const out = beforeSend({
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'Error', value: 'Could not reach pat@club.example' }],
        $current_url: 'https://www.timer.simple-tech.app/club/magic?token=secret',
      },
    });
    expect(out.properties.$exception_list[0].value).toBe('Could not reach [email]');
    expect(out.properties.$current_url).toBe('https://www.timer.simple-tech.app/club/magic');
  });

  it('stays off without a project key', () => {
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', '');
    expect(initPostHog()).toBeNull();
    expect(posthog.init).not.toHaveBeenCalled();
  });
});

// #255: a click says which control it hit, never whose name was on it.
describe('click capture', () => {
  beforeEach(() => {
    posthog.init.mockClear();
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_PUBLIC_POSTHOG_HOST', 'https://e.simple-tech.app');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends no element text and no attribute that can hold a name', () => {
    initPostHog();
    const config = posthog.init.mock.calls[0][1];
    expect(config.mask_all_text).toBe(true);
    expect(config.autocapture.element_attribute_ignorelist).toEqual(
      expect.arrayContaining(['aria-label', 'title', 'value', 'placeholder', 'href'])
    );
  });

  it('cuts the message out of a clicked share link', () => {
    initPostHog();
    const { before_send: beforeSend } = posthog.init.mock.calls[0][1];
    const out = beforeSend({
      event: '$autocapture',
      properties: { $external_click_url: 'https://wa.me/?text=Jane%20Doe%206:12' },
    });
    expect(out.properties.$external_click_url).toBe('https://wa.me/');
  });
});
