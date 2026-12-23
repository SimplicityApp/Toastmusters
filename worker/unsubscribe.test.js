import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  UNSUBSCRIBE_PATH,
  handleUnsubscribe,
  mailLogKey,
  optOutKey,
  recordOptOut,
  signUnsubscribe,
  unsubscribeUrl,
  verifyUnsubscribe,
} from './unsubscribe.js';
import { makeKv } from './durable-object-fake.js';

const SECRET = 'test-unsubscribe-key';
const ORIGIN = 'https://www.toastmusters.com';

const request = (url, method = 'GET', body) =>
  new Request(url, {
    method,
    ...(body !== undefined ? { body, headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
  });

async function call(url, env, method = 'GET', body) {
  const response = await handleUnsubscribe(request(url, method, body), new URL(url), env, { now: 1767600000000 });
  return { response, html: await response.text() };
}

afterEach(() => vi.restoreAllMocks());

describe('the signed link', () => {
  it('names the user and carries a signature only the key can make', () => {
    const url = new URL(unsubscribeUrl(ORIGIN, SECRET, 'uid_A-1'));
    expect(url.origin + url.pathname).toBe(`${ORIGIN}${UNSUBSCRIBE_PATH}`);
    expect(url.searchParams.get('u')).toBe('uid_A-1');
    expect(url.searchParams.get('s')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifyUnsubscribe(SECRET, 'uid_A-1', url.searchParams.get('s'))).toBe(true);
  });

  it('refuses another uid, another key, a cut-short signature and junk without throwing', () => {
    const sig = signUnsubscribe(SECRET, 'u1');
    expect(verifyUnsubscribe(SECRET, 'u2', sig)).toBe(false);
    expect(verifyUnsubscribe('other-key', 'u1', sig)).toBe(false);
    expect(verifyUnsubscribe(SECRET, 'u1', sig.slice(0, 42))).toBe(false);
    expect(verifyUnsubscribe(SECRET, 'u1', null)).toBe(false);
    expect(verifyUnsubscribe(SECRET, 'u 1', sig)).toBe(false);
    expect(verifyUnsubscribe('', 'u1', sig)).toBe(false);
  });

  it('is a signature of an unsubscribe only, not of the bare uid', async () => {
    const crypto = await import('node:crypto');
    const bare = crypto.createHmac('sha256', SECRET).update('u1').digest('base64url');
    expect(verifyUnsubscribe(SECRET, 'u1', bare)).toBe(false);
  });

  it('will not sign without a key or for something that is not a uid', () => {
    expect(() => signUnsubscribe('', 'u1')).toThrow(/UNSUBSCRIBE_SIGNING_KEY/);
    expect(() => signUnsubscribe(SECRET, 'a/b')).toThrow(/Zoom user id/);
  });
});

describe('recordOptOut', () => {
  it('writes the time once and keeps the first one', async () => {
    const kv = makeKv();
    expect(await recordOptOut(kv, 'u1', 100)).toEqual({ recorded: true, optedOutAt: 100 });
    expect(await recordOptOut(kv, 'u1', 200)).toEqual({ recorded: false, optedOutAt: 100 });
    expect(kv.puts).toHaveLength(1);
    expect(JSON.parse(kv.store.get(optOutKey('u1')).value)).toEqual({ optedOutAt: 100 });
  });

  it('keeps the opt-out and the send log in keys of their own', () => {
    expect(optOutKey('u1')).toBe('optout:zoom:u1');
    expect(mailLogKey('u1')).toBe('maillog:zoom:u1');
  });
});

describe('GET /unsubscribe', () => {
  const env = () => ({ PROFILES: makeKv(), UNSUBSCRIBE_SIGNING_KEY: SECRET });

  it('asks for a click and records nothing, so a mail scanner opening the link unsubscribes nobody', async () => {
    const e = env();
    const { response, html } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), e);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/html/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(html).toContain('<form method="post">');
    expect(html).toContain('>Unsubscribe</button>');
    expect(e.PROFILES.puts).toHaveLength(0);
  });

  it('tells someone who already opted out so, with no button', async () => {
    const e = env();
    await recordOptOut(e.PROFILES, 'u1', 1);
    const { response, html } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), e);
    expect(response.status).toBe(200);
    expect(html).toContain("You're unsubscribed");
    expect(html).not.toContain('<form');
  });

  it('answers a bad link with 400 and the other ways to opt out, before touching KV', async () => {
    const e = env();
    e.PROFILES.get = vi.fn();
    const { response, html } = await call(`${ORIGIN}${UNSUBSCRIBE_PATH}?u=u1&s=${'x'.repeat(43)}`, e);
    expect(response.status).toBe(400);
    expect(html).toContain("This unsubscribe link doesn't work");
    expect(html).toContain('href="/privacy"');
    expect(e.PROFILES.get).not.toHaveBeenCalled();

    expect((await call(`${ORIGIN}${UNSUBSCRIBE_PATH}`, e)).response.status).toBe(400);
  });

  it('says it cannot help, with 503, when the secret is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, html } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), { PROFILES: makeKv() });
    expect(response.status).toBe(503);
    expect(html).toContain("We couldn't record that just now");
  });

  it('refuses other methods', async () => {
    const { response } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), env(), 'PUT', '');
    expect(response.status).toBe(405);
  });
});

describe('POST /unsubscribe', () => {
  const env = () => ({ PROFILES: makeKv(), UNSUBSCRIBE_SIGNING_KEY: SECRET });

  it('keeps what Resend reported beside the person\'s own unsubscribe, whichever came first, and counts each once', async () => {
    const reportedFirst = makeKv();
    expect(await recordOptOut(reportedFirst, 'u1', 5, 'complained')).toEqual({ recorded: true, optedOutAt: 5 });
    expect(await reportedFirst.get('optout:zoom:u1', 'json')).toEqual({ optedOutAt: 5, reason: 'complained' });
    expect(await recordOptOut(reportedFirst, 'u1', 6, 'bounced')).toEqual({ recorded: false, optedOutAt: 5 });
    expect(await recordOptOut(reportedFirst, 'u1', 7)).toEqual({ recorded: true, optedOutAt: 5 });
    expect(await recordOptOut(reportedFirst, 'u1', 8)).toEqual({ recorded: false, optedOutAt: 5 });
    expect(await reportedFirst.get('optout:zoom:u1', 'json')).toEqual({ optedOutAt: 5, reason: 'complained', own: true });

    const ownFirst = makeKv();
    expect(await recordOptOut(ownFirst, 'u1', 5)).toEqual({ recorded: true, optedOutAt: 5 });
    expect(await recordOptOut(ownFirst, 'u1', 6, 'complained')).toEqual({ recorded: true, optedOutAt: 5 });
    expect(await recordOptOut(ownFirst, 'u1', 7)).toEqual({ recorded: false, optedOutAt: 5 });
    expect(await recordOptOut(ownFirst, 'u1', 8, 'complained')).toEqual({ recorded: false, optedOutAt: 5 });
    expect(await ownFirst.get('optout:zoom:u1', 'json')).toEqual({ optedOutAt: 5, reason: 'complained', own: true });
  });

  it("records the opt-out from the page's button", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env();
    const { response, html } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), e, 'POST', '');
    expect(response.status).toBe(200);
    expect(html).toContain("You're unsubscribed");
    expect(JSON.parse(e.PROFILES.store.get('optout:zoom:u1').value)).toEqual({ optedOutAt: 1767600000000 });
  });

  it("records a mail client's one-click POST (RFC 8058) the same way", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env();
    const { response } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u2'), e, 'POST', 'List-Unsubscribe=One-Click');
    expect(response.status).toBe(200);
    expect(e.PROFILES.store.has('optout:zoom:u2')).toBe(true);
  });

  it('records nothing for a link signed for someone else', async () => {
    const e = env();
    const forged = `${ORIGIN}${UNSUBSCRIBE_PATH}?u=victim&s=${signUnsubscribe(SECRET, 'attacker')}`;
    const { response } = await call(forged, e, 'POST', '');
    expect(response.status).toBe(400);
    expect(e.PROFILES.store.size).toBe(0);
  });

  it('says so, with 503, when KV will not take the write', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = env();
    e.PROFILES.put = vi.fn(async () => {
      throw new Error('kv down');
    });
    const { response, html } = await call(unsubscribeUrl(ORIGIN, SECRET, 'u1'), e, 'POST', '');
    expect(response.status).toBe(503);
    expect(html).toContain('Nothing was changed');
  });
});

describe('the email_unsubscribed event', () => {
  const posthog = () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const events = () => fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body));
    return { fetchImpl, events };
  };
  const env = () => ({ PROFILES: makeKv(), UNSUBSCRIBE_SIGNING_KEY: SECRET, POSTHOG_API_KEY: 'phc_test' });
  const post = (url, e, body, fetchImpl, ctx) =>
    handleUnsubscribe(request(url, 'POST', body), new URL(url), e, { now: 1767600000000, fetchImpl, ctx });

  it('links carry the campaign, unsigned, and only a campaign-shaped one', () => {
    expect(new URL(unsubscribeUrl(ORIGIN, SECRET, 'u1', '2027-01-pro-launch')).searchParams.get('c')).toBe('2027-01-pro-launch');
    expect(new URL(unsubscribeUrl(ORIGIN, SECRET, 'u1', 'no spaces')).searchParams.has('c')).toBe(false);
    expect(new URL(unsubscribeUrl(ORIGIN, SECRET, 'u1')).searchParams.has('c')).toBe(false);
  });

  it("goes to PostHog under the user's Zoom id, with the campaign and how they unsubscribed, never an address", async () => {
    const { fetchImpl, events } = posthog();
    const e = env();
    await post(unsubscribeUrl(ORIGIN, SECRET, 'u1', 'launch'), e, '', fetchImpl);
    await post(unsubscribeUrl(ORIGIN, SECRET, 'u2', 'launch'), e, 'List-Unsubscribe=One-Click', fetchImpl);

    expect(events().map((ev) => [ev.event, ev.properties.distinct_id, ev.properties.method, ev.properties.campaign])).toEqual([
      ['email_unsubscribed', 'zoom:u1', 'page', 'launch'],
      ['email_unsubscribed', 'zoom:u2', 'one-click', 'launch'],
    ]);
    expect(events()[0].properties.$host).toBe('www.toastmusters.com');
    expect(JSON.stringify(events())).not.toContain('@');
  });

  it('goes once: a second confirmation records nothing new and sends nothing', async () => {
    const { fetchImpl, events } = posthog();
    const e = env();
    const url = unsubscribeUrl(ORIGIN, SECRET, 'u1');
    await post(url, e, '', fetchImpl);
    await post(url, e, 'List-Unsubscribe=One-Click', fetchImpl);
    expect(events()).toHaveLength(1);
    expect(events()[0].properties).not.toHaveProperty('campaign');
  });

  it('never goes for a bad link, and waits in the background when the Worker can', async () => {
    const { fetchImpl, events } = posthog();
    const e = env();
    await post(`${ORIGIN}${UNSUBSCRIBE_PATH}?u=u1&s=${'x'.repeat(43)}`, e, '', fetchImpl);
    expect(events()).toHaveLength(0);

    const waitUntil = vi.fn();
    await post(unsubscribeUrl(ORIGIN, SECRET, 'u3'), e, '', fetchImpl, { waitUntil });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
    expect(events()).toHaveLength(1);
  });
});
