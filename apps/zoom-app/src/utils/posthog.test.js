import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('posthog-js', () => ({ default: { init: vi.fn() } }));

import posthog from 'posthog-js';
import { initPostHog } from './posthog';

describe('initPostHog', () => {
  beforeEach(() => {
    posthog.init.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // #195: Zoom for Windows answers a page request to any host off the app's
  // Domain Allow List with "403 Blocked". The app's own origin is always on it.
  it('sends a built app’s analytics to its own origin, whatever host .env names', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_PUBLIC_POSTHOG_HOST', 'https://e.simple-tech.app');

    initPostHog();

    expect(posthog.init).toHaveBeenCalledTimes(1);
    const [key, config] = posthog.init.mock.calls[0];
    expect(key).toBe('phc_test');
    expect(config.api_host).toBe('/api/relay');
    expect(config.ui_host).toBe('https://us.posthog.com');
  });

  it('needs no host variable in a built app', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_PUBLIC_POSTHOG_HOST', '');

    initPostHog();

    expect(posthog.init.mock.calls[0][1].api_host).toBe('/api/relay');
  });

  // The Vite dev server has no Worker behind it to answer the relay path.
  it('keeps the host from .env on the dev server', () => {
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_PUBLIC_POSTHOG_HOST', 'https://e.simple-tech.app');

    initPostHog();

    expect(posthog.init.mock.calls[0][1].api_host).toBe('https://e.simple-tech.app');
  });

  it('stays off without a project key', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', '');

    expect(initPostHog()).toBeNull();
    expect(posthog.init).not.toHaveBeenCalled();
  });
});

describe('exception autocapture', () => {
  beforeEach(() => {
    posthog.init.mockClear();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // The SDK loads its exception code from api_host/static/, so with the relay
  // as api_host Zoom for Windows sees no new host (#195).
  it('captures uncaught errors and rejections, not console errors, through the relay', () => {
    initPostHog();
    const config = posthog.init.mock.calls[0][1];
    expect(config.capture_exceptions).toEqual({
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    });
    expect(config.api_host).toBe('/api/relay');
  });

  it('scrubs every exception before it is sent', () => {
    initPostHog();
    const { before_send: beforeSend } = posthog.init.mock.calls[0][1];
    const out = beforeSend({
      event: '$exception',
      properties: { $exception_list: [{ type: 'Error', value: 'No agenda for "Jane Doe"' }], $current_url: 'https://zoom.x/?token=t' },
    });
    expect(out.properties.$exception_list[0].value).toBe('No agenda for "[redacted]"');
    expect(out.properties.$current_url).toBe('https://zoom.x/');

    const click = { event: 'timer_started', properties: { speaker: 'x' } };
    expect(beforeSend(click)).toBe(click);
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
