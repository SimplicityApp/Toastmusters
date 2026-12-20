import { describe, it, expect, vi, afterEach } from 'vitest';
import { handlePromotion } from './promotion.js';
import { mintSessionToken } from './session-token.js';
import { SESSION_COOKIE, WEB_SESSION_TTL_MS } from './auth.js';
import { PROMOTION } from '../packages/shared/promotion.js';

const SIGNING_KEY = 'test-session-signing-key';

const OFFER = Object.freeze({
  id: 'offer-test',
  starts: '2027-01-05T00:00:00-05:00',
  ends: '2027-02-01T00:00:00-05:00',
  lead: 'Launch price:',
  text: 'Pro for your club at an introductory price for the first year.',
  checkoutLine: 'Launch price applied at checkout.',
  terms: 'Renews at the regular price unless cancelled.',
  link: { label: 'See the offer', url: 'https://www.toastmusters.com/pro#offer' },
});
const DURING = Date.parse('2027-01-10T12:00:00Z');

function req({ method = 'GET', cookieUid } = {}) {
  const headers = { host: 'www.example.test' };
  if (cookieUid) {
    headers.cookie = `${SESSION_COOKIE}=${mintSessionToken(cookieUid, SIGNING_KEY, Date.now(), WEB_SESSION_TTL_MS)}`;
  }
  return new Request('https://www.example.test/api/promotion', { method, headers });
}

async function answer(env, options = {}, deps = { promotion: OFFER, now: DURING }) {
  const res = await handlePromotion(req(options), { SESSION_SIGNING_KEY: SIGNING_KEY, ...env }, undefined, deps);
  return { status: res.status, cache: res.headers.get('cache-control'), body: res.status === 200 ? await res.json() : null };
}

afterEach(() => vi.unstubAllGlobals());

describe('GET /api/promotion', () => {
  it('only answers GET', async () => {
    expect((await answer({ FLAGS_FORCE: '1' }, { method: 'POST' })).status).toBe(405);
  });

  it('says nothing about buying while pro is off, offer or not', async () => {
    const { body } = await answer({ FLAGS_FORCE: '0' });
    expect(body).toEqual({ pro: false, promotion: null });
  });

  it('gives the offer\'s copy while pro is on and the offer is live, and nothing else of it', async () => {
    const { body, cache } = await answer({ FLAGS_FORCE: '1' });
    expect(body).toEqual({
      pro: true,
      promotion: { id: 'offer-test', lead: 'Launch price:', text: OFFER.text, terms: OFFER.terms },
    });
    // Per visitor: the flag can differ from one to the next.
    expect(cache).toContain('no-store');
  });

  it('keeps to the offer\'s dates', async () => {
    for (const now of [Date.parse(OFFER.starts) - 1, Date.parse(OFFER.ends)]) {
      const { body } = await answer({ FLAGS_FORCE: '1' }, {}, { promotion: OFFER, now });
      expect(body).toEqual({ pro: true, promotion: null });
    }
  });

  it('keeps placeholder copy in the Worker, so the shipped offer is dark until its terms are set', async () => {
    const { body } = await answer({ FLAGS_FORCE: '1' }, {}, { promotion: { ...OFFER, text: '[OWNER: write me]' }, now: DURING });
    expect(body.promotion).toBeNull();
  });

  it('serves the shipped offer only inside its own dates', async () => {
    const starts = PROMOTION.starts ? Date.parse(PROMOTION.starts) : Date.now();
    const before = await answer({ FLAGS_FORCE: '1' }, {}, { now: starts - 60_000 });
    expect(before.body).toEqual({ pro: true, promotion: null });
    if (!PROMOTION.starts) return;
    const during = await answer({ FLAGS_FORCE: '1' }, {}, { now: starts + 24 * 60 * 60 * 1000 });
    const { id, lead, text, terms } = PROMOTION;
    expect(during.body).toEqual({ pro: true, promotion: { id, lead, text, terms } });
  });

  it('asks about pro for the signed-in visitor, and for an anonymous one', async () => {
    const asked = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        const { distinct_id: id } = JSON.parse(init.body);
        asked.push(id);
        return new Response(JSON.stringify({ flags: { pro: { key: 'pro', enabled: id === 'zoom:buyer' } } }), { status: 200 });
      })
    );
    const env = { FLAGS_FORCE: '', POSTHOG_API_KEY: 'phc_test' };

    expect((await answer(env, { cookieUid: 'buyer' })).body.pro).toBe(true);
    expect((await answer(env)).body).toEqual({ pro: false, promotion: null });
    expect(asked).toEqual(['zoom:buyer', 'anonymous']);
  });
});
