import { describe, it, expect, vi } from 'vitest';
import { CANCELLED_EVENT, POSTHOG_BATCH_URL, SENT_EVENT, posthogKeyFromEnv, posthogRecorder } from './posthog-events.mjs';

describe('posthogRecorder', () => {
  const ok = () => vi.fn(async () => new Response('{"status":1}'));

  it("sends one event per uid in one request, under the app's PostHog id, with no address", async () => {
    const fetchImpl = ok();
    const recorder = posthogRecorder({ apiKey: 'phc_test', host: 'www.toastmusters.com', environment: 'production', fetchImpl });
    const result = await recorder.record(SENT_EVENT, ['u1', 'u2'], { campaign: 'launch', scheduled: false }, '2027-01-05T14:00:00.000Z');

    expect(result).toEqual({ ok: true, count: 2 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(POSTHOG_BATCH_URL);
    const body = JSON.parse(init.body);
    expect(body.api_key).toBe('phc_test');
    expect(body.batch).toEqual([
      {
        event: 'announcement_email_sent',
        properties: { distinct_id: 'zoom:u1', environment: 'production', $host: 'www.toastmusters.com', campaign: 'launch', scheduled: false },
        timestamp: '2027-01-05T14:00:00.000Z',
      },
      expect.objectContaining({ properties: expect.objectContaining({ distinct_id: 'zoom:u2' }) }),
    ]);
  });

  it('does nothing without a key, and nothing for nobody', async () => {
    const fetchImpl = ok();
    expect(await posthogRecorder({ apiKey: '', host: 'h', environment: 'dev', fetchImpl }).record(CANCELLED_EVENT, ['u1'])).toMatchObject({ skipped: true });
    expect(await posthogRecorder({ apiKey: 'phc_x', host: 'h', environment: 'dev', fetchImpl }).record(CANCELLED_EVENT, [])).toEqual({ ok: true, count: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports a refusal or a lost connection instead of throwing', async () => {
    const refused = posthogRecorder({ apiKey: 'phc_x', host: 'h', environment: 'dev', fetchImpl: async () => new Response('', { status: 401 }) });
    expect(await refused.record(SENT_EVENT, ['u1'])).toMatchObject({ ok: false, message: 'PostHog answered 401' });
    const offline = posthogRecorder({ apiKey: 'phc_x', host: 'h', environment: 'dev', fetchImpl: async () => { throw new Error('offline'); } });
    expect(await offline.record(SENT_EVENT, ['u1'])).toMatchObject({ ok: false, message: 'offline' });
  });

  it('takes the key from POSTHOG_API_KEY, or the web build variable', () => {
    expect(posthogKeyFromEnv({ POSTHOG_API_KEY: ' phc_a ' })).toBe('phc_a');
    expect(posthogKeyFromEnv({ VITE_PUBLIC_POSTHOG_KEY: 'phc_b' })).toBe('phc_b');
    expect(posthogKeyFromEnv({})).toBe('');
  });
});
