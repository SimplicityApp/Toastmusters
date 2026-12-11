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
