import { describe, it, expect, vi } from 'vitest';

// The real modules pull in @zoom/appssdk, which hangs vitest under jsdom.
vi.mock('./zoomSdk', () => ({ openExternalUrl: vi.fn() }));
vi.mock('./zoomIdentity', () => ({ getSessionToken: vi.fn(() => null) }));

const { HANDOFF_ENDPOINT, openWebPage, requestSignedInUrl } = await import('./webHandoff');

const SIGNED_IN = 'https://www.example.test/api/auth/handoff?t=abc&to=%2Fclub%2Fadmin';
const PLAIN = 'https://www.example.test/club/admin';

const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('requestSignedInUrl', () => {
  it('asks the Worker with the session, for the page named', async () => {
    const fetchImpl = answer(200, { url: SIGNED_IN, expiresAt: 1 });
    const result = await requestSignedInUrl('/club/admin', { getToken: () => 'tok', fetchImpl });
    expect(result).toEqual({ url: SIGNED_IN, reason: null });
    const [path, init] = fetchImpl.mock.calls[0];
    expect(path).toBe(HANDOFF_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({ returnTo: '/club/admin' });
  });

  it('sends nothing without a session', async () => {
    const fetchImpl = vi.fn();
    expect(await requestSignedInUrl('/club/admin', { getToken: () => null, fetchImpl })).toEqual({ url: null, reason: 'no_session' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('says why there is no link', async () => {
    const ask = (fetchImpl) => requestSignedInUrl('/pro', { getToken: () => 'tok', fetchImpl });
    expect((await ask(answer(404, { error: 'Not found' }))).reason).toBe('unavailable');
    expect((await ask(answer(429, { error: 'too_many_attempts' }))).reason).toBe('status_429');
    expect((await ask(answer(200, { url: 'http://www.example.test/x' }))).reason).toBe('bad_answer');
    expect((await ask(answer(200, {}))).reason).toBe('bad_answer');
    expect((await ask(vi.fn(async () => { throw new TypeError('Failed to fetch'); }))).reason).toBe('network');
  });

  it('gives up after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      const pending = requestSignedInUrl('/pro', { getToken: () => 'tok', fetchImpl, timeoutMs: 4000 });
      await vi.advanceTimersByTimeAsync(4000);
      expect(await pending).toEqual({ url: null, reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('openWebPage', () => {
  it('opens the signed-in link when there is one', async () => {
    const open = vi.fn(async () => true);
    const result = await openWebPage('/club/admin', PLAIN, { getToken: () => 'tok', fetchImpl: answer(200, { url: SIGNED_IN }), open });
    expect(result).toEqual({ opened: true, signedIn: true, reason: null });
    expect(open.mock.calls).toEqual([[SIGNED_IN]]);
  });

  it('opens the plain link when there is none', async () => {
    const open = vi.fn(async () => true);
    const result = await openWebPage('/club/admin', PLAIN, { getToken: () => 'tok', fetchImpl: answer(404, {}), open });
    expect(result).toEqual({ opened: true, signedIn: false, reason: 'unavailable' });
    expect(open.mock.calls).toEqual([[PLAIN]]);
  });

  it('tries the plain link when the signed-in one would not open, and reports what happened', async () => {
    const open = vi.fn(async (url) => url === PLAIN);
    const result = await openWebPage('/club/admin', PLAIN, { getToken: () => 'tok', fetchImpl: answer(200, { url: SIGNED_IN }), open });
    expect(result).toEqual({ opened: true, signedIn: false, reason: 'open_failed' });
    expect(open.mock.calls).toEqual([[SIGNED_IN], [PLAIN]]);
  });
});
