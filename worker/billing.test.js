import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  handleBilling,
  customerByUidKey,
  uidByCustomerKey,
  readClubName,
  MAX_CLUB_NAME_LENGTH,
  activePromotionCode,
  isPromotionCodeRedeemable,
} from './billing.js';
import { mintSessionToken } from './session-token.js';
import { StripeError } from './stripe.js';

const SIGNING_KEY = 'test-session-signing-key';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value) => { store.set(key, value); },
  };
}

function fakeStripe(over = {}) {
  return {
    findPriceByLookupKey: vi.fn(async (key) => (key === 'pro_monthly' ? 'price_m' : key === 'pro_yearly' ? 'price_y' : null)),
    createCustomer: vi.fn(async () => ({ id: 'cus_new' })),
    createCheckoutSession: vi.fn(async () => ({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' })),
    retrieveCheckoutSession: vi.fn(async () => ({ id: 'cs_1', payment_status: 'paid', status: 'complete' })),
    createPortalSession: vi.fn(async () => ({ url: 'https://billing.stripe.com/p/1' })),
    retrieveSubscription: vi.fn(),
    retrievePromotionCode: vi.fn(async (id) => ({ id, object: 'promotion_code', active: true, expires_at: null, max_redemptions: null, times_redeemed: 0 })),
    ...over,
  };
}

let kv;
let env;
let stripe;

beforeEach(() => {
  kv = makeKv();
  // pro forced on: these cases are about billing itself. The flag-off
  // position of every billing route is asserted in flags.test.js.
  env = { PROFILES: kv, SESSION_SIGNING_KEY: SIGNING_KEY, STRIPE_SECRET_KEY: 'sk_test', WEB_ORIGIN: 'https://www.example.test', FLAGS_FORCE: '1' };
  stripe = fakeStripe();
});

function call(path, { method = 'POST', uid, body, token, query = '' } = {}) {
  const bearer = token ?? (uid ? mintSessionToken(uid, SIGNING_KEY) : null);
  const url = new URL(`https://zoom.example.test${path}${query}`);
  const request = new Request(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handleBilling(request, url, env, { stripe });
}

describe('handleBilling configuration', () => {
  it('answers 503 when Stripe or WEB_ORIGIN is not configured', async () => {
    const noKey = new URL('https://x/api/billing/checkout');
    expect((await handleBilling(new Request(noKey, { method: 'POST' }), noKey, { ...env, STRIPE_SECRET_KEY: undefined })).status).toBe(503);
    expect((await handleBilling(new Request(noKey, { method: 'POST' }), noKey, { ...env, WEB_ORIGIN: undefined }, { stripe })).status).toBe(503);
  });
});

describe('POST /api/billing/checkout', () => {
  it('requires a session', async () => {
    expect((await call('/api/billing/checkout', { body: { interval: 'monthly' } })).status).toBe(401);
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('rejects an unknown interval', async () => {
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'weekly' } });
    expect(res.status).toBe(400);
  });

  it('creates a customer once, then a subscription checkout bound to the uid', async () => {
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'yearly' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/c/cs_1', sessionId: 'cs_1' });

    expect(stripe.createCustomer).toHaveBeenCalledWith({ metadata: { uid: 'u1', zoom_uid: 'u1' } });
    expect(kv.store.get(customerByUidKey('u1'))).toBe('cus_new');
    expect(kv.store.get(uidByCustomerKey('cus_new'))).toBe('u1');

    const params = stripe.createCheckoutSession.mock.calls[0][0];
    expect(params).toMatchObject({
      mode: 'subscription',
      customer: 'cus_new',
      client_reference_id: 'u1',
      line_items: [{ price: 'price_y', quantity: 1 }],
      metadata: { uid: 'u1' },
      subscription_data: { metadata: { uid: 'u1' } },
      success_url: 'https://www.example.test/billing/success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://www.example.test/billing/cancel',
    });
    expect(params.automatic_tax).toBeUndefined();
  });

  it('reuses the remembered customer on a second checkout', async () => {
    kv.store.set(customerByUidKey('u1'), 'cus_existing');
    await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } });
    expect(stripe.createCustomer).not.toHaveBeenCalled();
    expect(stripe.createCheckoutSession.mock.calls[0][0].customer).toBe('cus_existing');
  });

  it('enables automatic tax only when the environment opts in', async () => {
    env.STRIPE_AUTOMATIC_TAX = '1';
    await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } });
    expect(stripe.createCheckoutSession.mock.calls[0][0].automatic_tax).toEqual({ enabled: true });
  });

  it('answers 503 when the price for the plan does not exist yet', async () => {
    stripe.findPriceByLookupKey.mockResolvedValue(null);
    expect((await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } })).status).toBe(503);
  });

  // Payment is the one moment the club's name naturally exists, so it travels
  // with it — into both metadata bags, which are read at different times.
  it('carries the club name into both metadata bags', async () => {
    await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly', clubName: '  Downtown   Speakers ' } });

    const params = stripe.createCheckoutSession.mock.calls[0][0];
    expect(params.metadata).toEqual({ uid: 'u1', club_name: 'Downtown Speakers' });
    expect(params.subscription_data.metadata).toEqual({ uid: 'u1', club_name: 'Downtown Speakers' });
  });

  // An empty field must never block a purchase, and must not send an empty key
  // either: a blank club_name in the dashboard reads as "they typed nothing
  // deliberately" rather than "they skipped it".
  it('omits the key cleanly when the buyer skipped the field', async () => {
    for (const clubName of [undefined, '', '   ', 42, null]) {
      stripe.createCheckoutSession.mockClear();
      const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly', clubName } });
      expect(res.status).toBe(200);
      const params = stripe.createCheckoutSession.mock.calls[0][0];
      expect(params.metadata).toEqual({ uid: 'u1' });
      expect(params.subscription_data.metadata).toEqual({ uid: 'u1' });
    }
  });

  // Stripe rejects the whole session over a metadata value past 500 characters,
  // so a pasted paragraph must not be able to cost someone their purchase.
  it('truncates a pasted essay rather than letting Stripe refuse the session', async () => {
    await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly', clubName: 'D'.repeat(400) } });
    expect(stripe.createCheckoutSession.mock.calls[0][0].metadata.club_name).toHaveLength(MAX_CLUB_NAME_LENGTH);
    expect(readClubName('D'.repeat(400))).toHaveLength(MAX_CLUB_NAME_LENGTH);
  });
});

// The launch promotion (CHECKOUT_PROMOTION_CODE): applied for the buyer while
// its code is live in Stripe, and never the reason checkout does not open.
describe('POST /api/billing/checkout with a launch promotion', () => {
  const PROMO = 'promo_1LaunchTest';
  const checkoutParams = () => stripe.createCheckoutSession.mock.calls.at(-1)[0];
  let quiet;

  beforeEach(() => {
    quiet = [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})];
  });
  afterEach(() => quiet.forEach((spy) => spy.mockRestore()));

  it('lets the buyer type a code when no promotion is configured, without asking Stripe about one', async () => {
    for (const value of [undefined, '', '   ']) {
      env.CHECKOUT_PROMOTION_CODE = value;
      const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'yearly' } });
      expect(res.status).toBe(200);
      expect(checkoutParams().allow_promotion_codes).toBe(true);
      expect(checkoutParams().discounts).toBeUndefined();
    }
    expect(stripe.retrievePromotionCode).not.toHaveBeenCalled();
  });

  it('applies a live code itself, and never sends both fields Stripe refuses together', async () => {
    env.CHECKOUT_PROMOTION_CODE = PROMO;
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'yearly' } });
    expect(res.status).toBe(200);
    expect(stripe.retrievePromotionCode).toHaveBeenCalledWith(PROMO);
    expect(checkoutParams().discounts).toEqual([{ promotion_code: PROMO }]);
    expect(checkoutParams()).not.toHaveProperty('allow_promotion_codes');
    // Everything else about the session is as without a promotion.
    expect(checkoutParams()).toMatchObject({ mode: 'subscription', line_items: [{ price: 'price_y', quantity: 1 }] });
  });

  it.each([
    ['inactive', { active: false }],
    ['expired', { expires_at: Math.floor(Date.now() / 1000) - 60 }],
    ['used up', { max_redemptions: 50, times_redeemed: 50 }],
    ['on a coupon that is no longer valid', { coupon: { id: 'LAUNCH', valid: false } }],
  ])('falls back to a typed code when the code is %s', async (_label, over) => {
    env.CHECKOUT_PROMOTION_CODE = PROMO;
    stripe.retrievePromotionCode.mockResolvedValue({ id: PROMO, active: true, ...over });
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } });
    expect(res.status).toBe(200);
    expect(checkoutParams().allow_promotion_codes).toBe(true);
    expect(checkoutParams().discounts).toBeUndefined();
  });

  it('falls back to a typed code when the lookup fails', async () => {
    env.CHECKOUT_PROMOTION_CODE = PROMO;
    for (const failure of [new StripeError(404, { error: { code: 'resource_missing', message: 'No such promotion code' } }), new TypeError('fetch failed')]) {
      stripe.retrievePromotionCode.mockRejectedValueOnce(failure);
      const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } });
      expect(res.status).toBe(200);
      expect(checkoutParams().allow_promotion_codes).toBe(true);
      expect(checkoutParams().discounts).toBeUndefined();
    }
  });

  it('does not ask Stripe about a value that is not a promotion code id', async () => {
    // The customer-facing code ("LAUNCH2027") is the easy mistake to make here.
    env.CHECKOUT_PROMOTION_CODE = 'LAUNCH2027';
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } });
    expect(res.status).toBe(200);
    expect(stripe.retrievePromotionCode).not.toHaveBeenCalled();
    expect(checkoutParams().allow_promotion_codes).toBe(true);
  });

  it('opens checkout without the discount when Stripe refuses it for this buyer', async () => {
    env.CHECKOUT_PROMOTION_CODE = PROMO;
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new StripeError(400, { error: { code: 'promotion_code_customer_not_first_time', message: 'This promotion code cannot be redeemed because the associated customer has prior transactions.' } })
    );
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'yearly' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/c/cs_1', sessionId: 'cs_1' });
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(2);
    expect(stripe.createCheckoutSession.mock.calls[0][0].discounts).toEqual([{ promotion_code: PROMO }]);
    expect(checkoutParams().allow_promotion_codes).toBe(true);
    expect(checkoutParams().discounts).toBeUndefined();
  });

  it('does not retry an outage, so the buyer sees the failure rather than a silent full price', async () => {
    env.CHECKOUT_PROMOTION_CODE = PROMO;
    stripe.createCheckoutSession.mockRejectedValueOnce(new StripeError(500, { error: { message: 'API error' } }));
    const res = await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'yearly' } });
    expect(res.status).toBe(502);
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe('activePromotionCode', () => {
  const NOW = Date.UTC(2027, 0, 10);

  it('is null without a Stripe call while the var is unset', async () => {
    const client = fakeStripe();
    expect(await activePromotionCode(client, {}, NOW)).toBeNull();
    expect(client.retrievePromotionCode).not.toHaveBeenCalled();
  });

  it('answers the trimmed id while the code is live', async () => {
    const client = fakeStripe();
    expect(await activePromotionCode(client, { CHECKOUT_PROMOTION_CODE: ' promo_ABC123 ' }, NOW)).toBe('promo_ABC123');
    expect(client.retrievePromotionCode).toHaveBeenCalledWith('promo_ABC123');
  });
});

describe('isPromotionCodeRedeemable', () => {
  const NOW = Date.UTC(2027, 0, 10);
  const live = { id: 'promo_1', active: true, expires_at: null, max_redemptions: null, times_redeemed: 0 };

  it('takes an active code with no expiry or limit', () => {
    expect(isPromotionCodeRedeemable(live, NOW)).toBe(true);
  });

  it('keeps to the expiry, to the second', () => {
    const at = Math.floor(NOW / 1000);
    expect(isPromotionCodeRedeemable({ ...live, expires_at: at + 1 }, NOW)).toBe(true);
    expect(isPromotionCodeRedeemable({ ...live, expires_at: at }, NOW)).toBe(false);
  });

  it('keeps to the redemption limit', () => {
    expect(isPromotionCodeRedeemable({ ...live, max_redemptions: 3, times_redeemed: 2 }, NOW)).toBe(true);
    expect(isPromotionCodeRedeemable({ ...live, max_redemptions: 3, times_redeemed: 3 }, NOW)).toBe(false);
  });

  it('reads the coupon wherever the API version puts it, and only when it is embedded', () => {
    expect(isPromotionCodeRedeemable({ ...live, coupon: { valid: false } }, NOW)).toBe(false);
    expect(isPromotionCodeRedeemable({ ...live, promotion: { type: 'coupon', coupon: { valid: false } } }, NOW)).toBe(false);
    expect(isPromotionCodeRedeemable({ ...live, coupon: { valid: true } }, NOW)).toBe(true);
    // Newer API versions name the coupon without embedding it: Checkout is the check then.
    expect(isPromotionCodeRedeemable({ ...live, promotion: { type: 'coupon', coupon: 'LAUNCH' } }, NOW)).toBe(true);
  });

  it('takes nothing it cannot read as an active code', () => {
    expect(isPromotionCodeRedeemable(null, NOW)).toBe(false);
    expect(isPromotionCodeRedeemable({ id: 'promo_1' }, NOW)).toBe(false);
  });
});

describe('pro off', () => {
  it('hides checkout and the portal behind a bare 404, after the session check', async () => {
    env.FLAGS_FORCE = '0';
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      kv.store.set(customerByUidKey('u1'), 'cus_1');
      expect((await call('/api/billing/checkout', { body: { interval: 'monthly' } })).status).toBe(401);
      expect((await call('/api/billing/checkout', { uid: 'u1', body: { interval: 'monthly' } })).status).toBe(404);
      expect((await call('/api/billing/portal', { uid: 'u1' })).status).toBe(404);
      expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
      expect(stripe.createPortalSession).not.toHaveBeenCalled();
      // The reason is in the log only, never on the wire.
      expect(log).toHaveBeenCalledWith('flag off: pro', 'checkout');
    } finally {
      log.mockRestore();
    }
  });
});

describe('POST /api/billing/portal', () => {
  it('requires a session and an existing customer', async () => {
    expect((await call('/api/billing/portal')).status).toBe(401);
    expect((await call('/api/billing/portal', { uid: 'u1' })).status).toBe(404);
  });

  it('opens the portal for the remembered customer, returning to the account page', async () => {
    kv.store.set(customerByUidKey('u1'), 'cus_1');
    const res = await call('/api/billing/portal', { uid: 'u1' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://billing.stripe.com/p/1' });
    expect(stripe.createPortalSession).toHaveBeenCalledWith({ customer: 'cus_1', return_url: 'https://www.example.test/account' });
  });
});

describe('GET /api/billing/checkout-status', () => {
  it('needs no session and reveals only whether the session was paid', async () => {
    const res = await call('/api/billing/checkout-status', { method: 'GET', query: '?session_id=cs_test_abc' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paid: true });
  });

  it('rejects ids that are not Checkout session ids', async () => {
    expect((await call('/api/billing/checkout-status', { method: 'GET', query: '?session_id=../etc' })).status).toBe(400);
    expect((await call('/api/billing/checkout-status', { method: 'GET' })).status).toBe(400);
    expect(stripe.retrieveCheckoutSession).not.toHaveBeenCalled();
  });

  it('reports unpaid sessions as not paid', async () => {
    stripe.retrieveCheckoutSession.mockResolvedValue({ id: 'cs_1', payment_status: 'unpaid', status: 'open' });
    expect(await (await call('/api/billing/checkout-status', { method: 'GET', query: '?session_id=cs_1' })).json()).toEqual({ paid: false });
  });
});
