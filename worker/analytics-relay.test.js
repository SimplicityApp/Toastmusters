import { describe, it, expect, vi } from 'vitest';
import { handleAnalyticsRelay, isAnalyticsRelayPath } from './analytics-relay.js';

const ORIGIN = 'https://zoom.timer.simple-tech.app';

// An ExecutionContext that keeps its waitUntil promises.
function createCtx() {
  const promises = [];
  return { waitUntil: (p) => promises.push(p), settle: () => Promise.allSettled(promises) };
}

// PostHog, answering every request the same way and remembering what it was sent.
function upstream(response = () => new Response('{"status":1}', { headers: { 'content-type': 'application/json' } })) {
  return vi.fn(async () => response());
}

function relay(path, { method = 'GET', headers = {}, body, fetchImpl = upstream(), cache, ctx = createCtx() } = {}) {
  const url = new URL(`${ORIGIN}/api/relay${path}`);
  const request = new Request(url, { method, headers, body });
  return handleAnalyticsRelay(request, url, ctx, { fetchImpl, cache }).then((response) => ({ response, fetchImpl, ctx }));
}

describe('isAnalyticsRelayPath', () => {
  it('takes the relay path and everything under it, and nothing that only starts like it', () => {
    expect(isAnalyticsRelayPath('/api/relay')).toBe(true);
    expect(isAnalyticsRelayPath('/api/relay/e/')).toBe(true);
    expect(isAnalyticsRelayPath('/api/relays')).toBe(false);
    expect(isAnalyticsRelayPath('/api/profile')).toBe(false);
  });
});

describe('the analytics relay', () => {
  it('passes an event on to the PostHog API with its query, method and body', async () => {
    const { response, fetchImpl } = await relay('/e/?ip=0&compression=gzip-js', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'compressed-batch',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 1 });
    const [target, init] = fetchImpl.mock.calls[0];
    expect(target).toBe('https://us.i.posthog.com/e/?ip=0&compression=gzip-js');
    expect(init.method).toBe('POST');
    expect(init.headers.get('content-type')).toBe('text/plain');
    expect(await new Response(init.body).text()).toBe('compressed-batch');
  });

  it("fetches the SDK's scripts and remote config from the asset host", async () => {
    const first = await relay('/static/surveys.js?v=1.410.6');
    expect(first.fetchImpl.mock.calls[0][0]).toBe('https://us-assets.i.posthog.com/static/surveys.js?v=1.410.6');

    const second = await relay('/array/phc_test/config.js');
    expect(second.fetchImpl.mock.calls[0][0]).toBe('https://us-assets.i.posthog.com/array/phc_test/config.js');
  });

  // What a same-origin request carries that PostHog has no business seeing.
  it("keeps this origin's cookie, the Zoom session and Zoom's app context to itself", async () => {
    const { fetchImpl } = await relay('/flags/?v=2', {
      method: 'POST',
      headers: {
        cookie: 'tt_session=secret',
        authorization: 'Bearer zoom-session-token',
        'x-zoom-app-context': 'encrypted-user-and-meeting',
        'user-agent': 'Mozilla/5.0 ZoomApps/1.0',
      },
      body: '{}',
    });

    const sent = fetchImpl.mock.calls[0][1].headers;
    expect(sent.get('cookie')).toBeNull();
    expect(sent.get('authorization')).toBeNull();
    expect(sent.get('x-zoom-app-context')).toBeNull();
    expect(sent.get('user-agent')).toBe('Mozilla/5.0 ZoomApps/1.0');
  });

  it("passes on PostHog's own project token, which newer SDK endpoints send as a bearer", async () => {
    const { fetchImpl } = await relay('/i/v1/e/', {
      method: 'POST',
      headers: { authorization: 'Bearer phc_project_token' },
      body: '{}',
    });

    expect(fetchImpl.mock.calls[0][1].headers.get('authorization')).toBe('Bearer phc_project_token');
  });

  // Without it every Windows and Mac user would be placed at a Cloudflare data center.
  it("tells PostHog the visitor's address, not a forged one", async () => {
    const { fetchImpl } = await relay('/e/', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '10.0.0.1' },
      body: '{}',
    });

    const sent = fetchImpl.mock.calls[0][1].headers;
    expect(sent.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(sent.get('cf-connecting-ip')).toBeNull();
  });

  it("does not hand the page PostHog's cookies or its cross-origin grant", async () => {
    const { response } = await relay('/e/', {
      method: 'POST',
      body: '{}',
      fetchImpl: upstream(() => new Response('{"status":1}', {
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'ph=1; Path=/',
          'access-control-allow-origin': ORIGIN,
          'access-control-allow-credentials': 'true',
        },
      })),
    });

    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it("passes PostHog's own refusal on unchanged", async () => {
    const { response } = await relay('/e/', {
      method: 'POST',
      body: 'x',
      fetchImpl: upstream(() => new Response('bad payload', { status: 400 })),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe('bad payload');
  });

  // AC-4: analytics down must cost the timer nothing, so the route never throws.
  it('answers 502 when PostHog cannot be reached', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { response } = await relay('/e/', {
      method: 'POST',
      body: '{}',
      fetchImpl: vi.fn(async () => { throw new Error('connect timeout'); }),
    });

    expect(response.status).toBe(502);
    expect(warned).toHaveBeenCalledWith('Analytics relay failed:', 'connect timeout');
    warned.mockRestore();
  });

  it('refuses methods the SDK never uses, without calling PostHog', async () => {
    const { response, fetchImpl } = await relay('/api/projects/1/', { method: 'DELETE' });

    expect(response.status).toBe(405);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe('the edge copy of the SDK files', () => {
    function makeCache(hit) {
      return { match: vi.fn(async () => hit), put: vi.fn(async () => {}) };
    }

    it('answers from the edge without asking PostHog again', async () => {
      const cache = makeCache(new Response('cached script'));
      const { response, fetchImpl } = await relay('/static/array.js', { cache });

      expect(await response.text()).toBe('cached script');
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('keeps a fetched script at the edge, after the response has gone out', async () => {
      const cache = makeCache(undefined);
      const { response, ctx } = await relay('/static/array.js', {
        cache,
        fetchImpl: upstream(() => new Response('script', { headers: { 'cache-control': 'public, max-age=300' } })),
      });
      await ctx.settle();

      expect(await response.text()).toBe('script');
      expect(cache.put).toHaveBeenCalledTimes(1);
      expect(await cache.put.mock.calls[0][1].text()).toBe('script');
    });

    it('never keeps an event, a flags answer or a failed fetch', async () => {
      const cache = makeCache(undefined);
      await relay('/e/', { method: 'POST', body: '{}', cache });
      await relay('/flags/?v=2', { method: 'POST', body: '{}', cache });
      const missing = await relay('/static/gone.js', { cache, fetchImpl: upstream(() => new Response('', { status: 404 })) });
      await missing.ctx.settle();

      expect(cache.put).not.toHaveBeenCalled();
    });
  });
});
