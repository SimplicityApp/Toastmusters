import { describe, it, expect, vi, afterEach } from 'vitest';
import { capturePostHogEvent, deterministicEventUuid, POSTHOG_CAPTURE_URL } from './posthog.js';

const env = { POSTHOG_API_KEY: 'phc_test' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('capturePostHogEvent', () => {
  it('POSTs one event to the capture API with the key, name, properties and a timestamp', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await capturePostHogEvent(env, 'web_signin_failed', { distinct_id: 'signin:n1', reason: 'profile' }, { fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(POSTHOG_CAPTURE_URL);
    expect(url).toBe('https://us.i.posthog.com/capture/');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(init.body);
    expect(body).toEqual({
      api_key: 'phc_test',
      event: 'web_signin_failed',
      properties: { distinct_id: 'signin:n1', $geoip_disable: true, reason: 'profile' },
      timestamp: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  // The Worker's address is Cloudflare's: GeoIP on it moved people to a US
  // data centre (dev, 2026-12-17). Their own browser events place them.
  it('turns off GeoIP, so a server event never moves its person, unless the caller opts in', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await capturePostHogEvent(env, '$set', { distinct_id: 'zoom:u1', $set: { plan: 'pro' } }, { fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).properties.$geoip_disable).toBe(true);

    await capturePostHogEvent(env, 'x', { distinct_id: 'zoom:u1', $geoip_disable: false }, { fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).properties.$geoip_disable).toBe(false);
  });

  it('falls back to the webhook distinct id when none is given', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await capturePostHogEvent(env, 'zoom_meeting_started', {}, { fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).properties.distinct_id).toBe('zoom-webhook');
  });

  it('does nothing without an API key', async () => {
    const fetchImpl = vi.fn();
    await capturePostHogEvent({}, 'web_signin_succeeded', { distinct_id: 'zoom:u1' }, { fetchImpl });
    await capturePostHogEvent(undefined, 'web_signin_succeeded', {}, { fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('swallows a failed fetch and logs it, never throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });
    await expect(capturePostHogEvent(env, 'web_signin_failed', {}, { fetchImpl })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('PostHog capture failed:', 'network down');
  });

  it('uses the global fetch when none is injected', async () => {
    const globalFetch = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', globalFetch);
    try {
      await capturePostHogEvent(env, 'zoom_app_uninstalled', { distinct_id: 'u1' });
      expect(globalFetch).toHaveBeenCalledWith(POSTHOG_CAPTURE_URL, expect.objectContaining({ method: 'POST' }));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('one event, however often it is sent', () => {
  it('passes a uuid and a timestamp through when given', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const uuid = await deterministicEventUuid('stripe:evt_1:subscription_started');
    await capturePostHogEvent(env, 'subscription_started', { distinct_id: 'zoom:u1' }, {
      fetchImpl,
      uuid,
      timestamp: '2027-01-05T10:00:00.000Z',
    });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.uuid).toBe(uuid);
    expect(body.timestamp).toBe('2027-01-05T10:00:00.000Z');
  });

  it('derives the same UUID from the same key, and a different one from another', async () => {
    const a = await deterministicEventUuid('stripe:evt_1:subscription_started');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await deterministicEventUuid('stripe:evt_1:subscription_started')).toBe(a);
    expect(await deterministicEventUuid('stripe:evt_2:subscription_started')).not.toBe(a);
  });
});
