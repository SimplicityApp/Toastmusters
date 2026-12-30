// #244 verify: the reconcile rule the oracle's scenarios never reach. A Pro record
// that matches its Stripe subscription, but that subscription has ended while the
// same customer pays through another one: KV follows the old subscription.
import { describe, it, expect } from 'vitest';
import { account, customerLinks, entitlement, snapshotOf, stripeSubscription } from './core-fixtures.mjs';
import { reconcile } from './reconcile.mjs';

describe('reconcile: pro-not-live-subscription', () => {
  it('reports a Pro record on an ended subscription while the customer has a live one', async () => {
    const records = {
      ...account('u_switch'),
      ...customerLinks('u_switch', 'cus_switch'),
      ...entitlement('u_switch', 'cus_switch', 'sub_old', { status: 'canceled' }),
    };
    const stripe = [
      stripeSubscription('sub_old', 'cus_switch', 'u_switch', { status: 'canceled' }),
      stripeSubscription('sub_new', 'cus_switch', 'u_switch', { status: 'active' }),
    ];
    const { findings } = await reconcile(snapshotOf(records), { stripeSubscriptions: stripe });
    const stale = findings.filter((finding) => finding.check === 'pro-not-live-subscription');
    expect(stale).toHaveLength(1);
    expect(JSON.stringify(stale[0])).toContain('sub_new');
  });
});
