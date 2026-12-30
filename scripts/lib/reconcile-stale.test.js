// #244 verify: the reconcile rule the oracle's scenarios never reach. A Pro record
// that matches its Stripe subscription, but that subscription has ended while the
// same customer pays through another one: KV follows the old subscription.
import { describe, it, expect, vi } from 'vitest';
import { DAY, PERIOD_END, account, customerLinks, entitlement, snapshotOf, stripeSubscription } from './core-fixtures.mjs';
import { fetchStripeSubscriptions, reconcile } from './reconcile.mjs';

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

// #339: while a period is unpaid, KV holds where it starts and Stripe says where it ends.
describe('reconcile: an unpaid period', () => {
  const START = PERIOD_END - 30 * DAY;
  const differences = async (status, invoice, ourEnd) => {
    const records = {
      ...account('u_owes'),
      ...customerLinks('u_owes', 'cus_owes'),
      ...entitlement('u_owes', 'cus_owes', 'sub_owes', { status, periodEnd: ourEnd }),
    };
    const subscription = {
      ...stripeSubscription('sub_owes', 'cus_owes', 'u_owes', { status }),
      current_period_start: START / 1000,
      latest_invoice: { id: 'in_1', status: invoice },
    };
    const { findings } = await reconcile(snapshotOf(records), { stripeSubscriptions: [subscription] });
    return findings.filter((finding) => finding.check === 'pro-differs-from-stripe');
  };

  it.each([['past_due', 'open'], ['canceled', 'open'], ['canceled', 'uncollectible']])(
    'agrees with a %s record that ends where the unpaid period starts (invoice %s)',
    async (status, invoice) => {
      expect(await differences(status, invoice, START)).toEqual([]);
      expect(await differences(status, invoice, PERIOD_END)).toHaveLength(1);
    }
  );

  it('asks Stripe for the latest invoice, which says whether the period is paid', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ data: [], has_more: false }));
    await fetchStripeSubscriptions('rk_test', fetchImpl);
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.getAll('expand[]')).toEqual(['data.latest_invoice']);
  });
});
