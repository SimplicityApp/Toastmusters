# Billing — Pro plan, Stripe, entitlements

Pro = **one Pro account for your whole club**: the club's shared timing presets,
its brand kit on cards and reports, its meeting archive, and the buyer's own
settings and card artwork synced between devices. The timer is free, always.
Bought per Zoom user, monthly or yearly, billed by our own Stripe account (not
Zoom's Marketplace billing, which is US-only).

The subscription is attached to the buyer; the **club** is what the rest of the
timers get, and it is a separate credential entirely. See
[CLUBS.md](./CLUBS.md) for the club model. This document covers the money.

## How it fits together

```
Zoom app ── POST /api/zoom/session ──▶ Worker ── uid + entitlement
   │                                       ▲
   │ Upgrade → POST /api/billing/checkout  │  Stripe webhook
   ▼                                       │  POST /api/stripe/webhook
System browser: Stripe Checkout ──────────▶ Stripe ───────┘
   │
   └─ redirected to WEB_ORIGIN/billing/success (asks GET /api/billing/checkout-status)
Zoom app polls GET /api/me until plan === 'pro'
```

- Identity: the Zoom `uid` from the decrypted app context (`worker/session.js`).
- Entitlement: `worker/entitlements.js`. Stored in the `PROFILES` KV namespace
  under `entitlement:zoom:<uid>`; hand grants under `grant:zoom:<uid>`;
  Stripe links under `stripe:customer:<cus_id>` / `stripe:customer-by-uid:zoom:<uid>`;
  processed webhook ids under `stripe:event:<evt_id>` (30-day TTL);
  payments waiting to become a club under `club-pending:<cus_id>`.
  Bind a namespace as `ENTITLEMENTS` to move them; no code change.
- Club records live in the same namespace under their own prefixes — `club:`,
  `club-by-code:`, `club-by-customer:`, `club-by-email:`, `club-presets:`, `club-cards:`,
  `club-member:`, `club-of:`, `club-magic:`, `meeting:`, `speech:`,
  `report-share:`. The full inventory is in
  [CLUBS.md](./CLUBS.md#kv-inventory).
- Gate: `PUT /api/profile` and `PUT /api/assets/*` answer `402 upgrade_required`
  for free users. GET stays open so a lapsed user keeps their data.
  `resolveAccess()` grants if the buyer's own subscription **or** the club the
  account is in says yes (found from the uid through `club-of:zoom:<uid>`), so a
  club member passes the same gate on every computer they sign in on.
- Grace: `past_due` keeps Pro for 7 days after the paid period ends; `canceled`
  keeps Pro until it ends. The identical rules govern a club, so grace and
  lapse behave the same whether the money is attached to a person or to a club.
- `currentPeriodEnd` in our records is the end of the last period **paid for**,
  not always Stripe's `current_period_end`: Stripe moves that forward at renewal
  and leaves it there when the payment fails. While the latest invoice is unpaid
  the record holds the start of the current period instead (`projectSubscription`,
  `worker/entitlements.js`).
- `ENTITLEMENT_ENFORCE="0"` (dev) lets everyone through while still reporting
  `plan: "free"`, so the Upgrade button shows and Checkout can be tested.

## One-time Stripe setup (dashboard)

Do this in **test mode** first, then repeat in live mode.

1. Product "Toastmasters Timer Pro" with two recurring prices. Set their
   **lookup keys** to exactly `pro_monthly` and `pro_yearly`. The code finds
   prices by these keys; no price ids live in the repo.
2. Customer portal (Settings → Billing → Customer portal): enable cancel and
   payment-method update.
3. Webhook endpoint: `https://<WEB_ORIGIN>/api/stripe/webhook` with events
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`,
   `invoice.payment_failed`, `invoice.paid`, `charge.refunded`. Copy its signing
   secret (`whsec_…`).
   `invoice.paid` stores the plan again, for someone who pays after Stripe gave up:
   their subscription stays canceled, and Pro lasts to the end of the period they paid
   for. It is also how renewals (`subscription_renewed`) reach PostHog.
   `charge.refunded` changes no state; it is how refunds (`subscription_refunded`) do. Both
   were added to the existing live and test endpoints on 2026-12-21 (7 events each).
   See [PRO_LAUNCH_ANALYTICS.md](./PRO_LAUNCH_ANALYTICS.md).
4. Failed payments (Settings → Billing): retry for less than a month, then cancel
   the subscription. The 7-day grace counts from the start of the unpaid period, so
   a monthly plan still being retried when its next period starts would get 7 more
   days.
5. Optional: enable Stripe Tax, then set var `STRIPE_AUTOMATIC_TAX` to `"1"`.

## Secrets and vars

```bash
# dev (test keys)
npx wrangler secret put STRIPE_SECRET_KEY --env dev
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env dev
# prod (live keys)
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

Vars are in `wrangler.jsonc` per environment: `WEB_ORIGIN`,
`ENTITLEMENT_ENFORCE`, `STRIPE_AUTOMATIC_TAX`, `CHECKOUT_PROMOTION_CODE`.
Local: `.dev.vars`.

## A launch promotion

Two halves, both dark until set: what the apps say, and what Checkout charges.
Set both, or the apps promise a price Stripe does not charge.

**What Checkout charges.** In Stripe (test mode for dev, live for prod), make a
coupon (for example "first year at CA$X": `amount_off` or `percent_off`,
`duration: once` on a yearly price or `repeating` for N months), then a
**promotion code** on it with its own expiry and, if wanted, a redemption limit.
Copy the promotion code's **id** (`promo_…`, not the code a buyer types) into
`CHECKOUT_PROMOTION_CODE` in `wrangler.jsonc` for that environment and deploy.
Checkout then applies it for the buyer (`discounts`) instead of offering the
typed-code field (`allow_promotion_codes`); Stripe refuses both together. If the
var is empty, the code is inactive, expired or used up, or the lookup fails,
Checkout falls back to the typed-code field, and if Stripe refuses the code for a
buyer (a first-time-only code and a returning customer, say) the session opens
without it. Checkout never fails because of the promotion
(`worker/billing.js`, `billing.test.js`).

**What the apps say.** `PROMOTION` in `packages/shared/promotion.js`: `starts`,
`ends` and the copy (`lead`, `text`, `checkoutLine`, `terms`). Every field shows
an `[OWNER: …]` placeholder until written; nothing shows anywhere while any is
left or while a date is missing. Once set, inside those dates and wherever the
`pro` flag is on, the offer appears as:

- the announcement above the tabs in the Zoom app, and on the website's landing
  page, account page and web timer panel (dismissible, remembered per device);
- one line beside Monthly / Yearly in the Zoom app's Upgrade dialog and on the
  website's account page;
- an offer box in "How to get Pro" on `/pro`, served by `GET /api/promotion`.

Copy: an introductory or launch price that renews at the regular price, with that
price named. No "was/now" and no "% off": Pro has never sold at another price, so
there is no ordinary price to compare against (Competition Act). To try copy
before setting the terms, run the dev server and, in the browser console,
`localStorage.setItem('toastmaster_promotion_preview', JSON.stringify({...}))`
with every field and dates around today, then reload. Production builds ignore it.

A later offer gets a new `id`: the id is what a dismissed banner remembers.

**The launch offer, as set up (2026-12-17).** A "Launch price" coupon, CA$20 off
the first invoice (`duration: once`), limited to the Pro product, with the
promotion code `LAUNCH2027` expiring 2027-02-28 23:59 EST. On Yearly that is
CA$39.99 for the first year; on Monthly, Stripe caps the discount at the invoice,
so the first month is free. `PROMOTION` runs from 2026-12-20 (launch day) to 2027-02-28 (the
code's expiry) with draft copy that says both; fine-tune it there, keeping the
banner line about as short (it was measured at two lines in a 360 px Zoom panel).

| | Coupon | Promotion code (`CHECKOUT_PROMOTION_CODE`) | State |
|---|---|---|---|
| Test (dev) | `SVyY3tVA` | `promo_1UnfxAFw6qlsQBsUGdseY1rq` | active |
| Live (prod) | `zB1rANJD` | `promo_1UnfziFw6qlsQBsUR7XAnTzg` | archived |

Stripe codes have no start date, and the typed-code field is open today, so the
live code stays archived until launch day: then, in live mode, Product catalog →
Coupons → Launch price → the `LAUNCH2027` row's ⋯ → Unarchive promotion code. No
deploy: Checkout reads the code's state on every session. Archive it again to
stop the offer early.

## Analytics

The webhook also tells PostHog what each payment means (`subscription_started`,
`_renewed`, `_payment_failed`, `_canceled`, `_reactivated`, `_ended`, `_refunded`;
`worker/billing-analytics.js`) and sets the `plan` person property of everyone whose
plan it moved (`worker/plan-property.js`). Both run after the event is processed and
remembered, so PostHog being down never turns Stripe's 200 into a retry. Events are
sent as `zoom:<uid>`, never with an email address or a name. The funnel, the
properties and the insights to build are in
[PRO_LAUNCH_ANALYTICS.md](./PRO_LAUNCH_ANALYTICS.md).

## Comping a user (owner, testers)

```bash
# forever
npx wrangler kv key put --binding PROFILES --env dev 'grant:zoom:<uid>' '{"reason":"owner"}'
# until a date (epoch ms)
npx wrangler kv key put --binding PROFILES --env dev 'grant:zoom:<uid>' '{"reason":"beta","exp":1790000000000}'
# revoke
npx wrangler kv key delete --binding PROFILES --env dev 'grant:zoom:<uid>'
```

Drop `--env dev` for production.

## Testing on dev

1. Set the dev secrets above (test mode) and deploy: `npm run cf:deploy:dev`.
2. In the Zoom app (dev), Footer → **Upgrade** → Monthly. A Stripe test page
   opens in the browser. Pay with `4242 4242 4242 4242`.
3. The success page says "You are on Pro". Within ~10 s the Zoom app flips to
   **Pro** and pushes its settings (`PUT /api/profile` → 200 in `wrangler tail --env dev`).
4. Stripe dashboard → the customer → cancel the subscription. On the next
   `customer.subscription.updated`/`deleted`, the app stays Pro until the period
   end, then reads `402` on pushes and shows Upgrade again.
5. Use Stripe **test clocks** to advance time through renewal, `past_due`, and
   cancellation without waiting a month.
6. `node scripts/club-cli.mjs pending --env dev` shows the payment waiting for a
   club, with the name typed at checkout and the email Stripe collected. Mint it
   with `create --pending <cus_id>` and enter the code in the Upgrade modal of a
   second Zoom account, signed in and with the app approved (up to 3 accounts
   besides the buyer).
7. Hand-edit the club record to `past_due` / `canceled` to walk a club member
   through grace and lapse — see
   [CLUBS.md](./CLUBS.md#grace-and-lapse).

## Turning a payment into a club

Checkout carries two facts nothing else knows: what the buyer called their club,
and an address to reach them at. Payment is the only moment both naturally
exist, so the webhook persists them instead of leaving them in Stripe for
someone to dig out later.

```
POST /api/billing/checkout  { interval, clubName? }
  metadata:                    { uid, club_name? }
  subscription_data.metadata:  { uid, club_name? }

on checkout.session.completed
  rememberCustomer(uid, cus)
  applySubscription(...)   → all of the customer's subscriptions, the current one picked
                           → writeEntitlement(uid, …)
                           → syncClubToSubscription(cus, …)
  createClubForSubscriber(uid, clubName, email)                  ← the club
  on failure only: put club-pending:<cus_id> { uid, clubName, email,
                              stripeCustomerId, checkoutSessionId, paidAt }
```

Creation runs **after** `applySubscription`, because the club copies its plan
fields off the buyer's entitlement record and that record has to exist first.

It is also wrapped: a failure to mint the club must never fail the sale, so the
pending record and `scripts/club-cli.mjs` remain as a fallback. An operator now
handles exceptions rather than every sale.

`clubName` is **optional and never blocks checkout**: an empty field mints a club
called `Club 7K2QM9`, which an officer renames from the console. The field is
capped at 80 characters, because Stripe rejects the whole Checkout session over a
metadata value past 500.

Nothing is queued for a customer who already owns a club (`club-by-customer:` is
checked first), so a buyer re-subscribing after a lapse does not create a second
club for an operator to mint by mistake.

A subscriber who has no club — anyone who paid before this existed, anyone whose
creation failed — can mint their own from **Set up my club** on `/account` or in
the Zoom app's Pro panel (`POST /api/club/create`). See
[CLUBS.md](./CLUBS.md#creating-a-club) for who may and what the club inherits.

For the exceptions, a human turns a pending payment into a club:

```bash
# what is waiting
node scripts/club-cli.mjs pending --env dev

# mint one — name, uid, billing address and customer id all come from the record
node scripts/club-cli.mjs create --env dev --pending cus_123 --tz America/Toronto
```

`create --pending` writes `club:`, `club-by-code:`, `club-by-customer:`,
`club-by-email:` and a `club-member:` record making the buyer the first admin,
then clears the pending key. It prints the code and the `/pro/<code>` link to
mail to the buyer. Flags override the record, so a typo in the buyer's club name
is `--name "Correct Name"` rather than a KV edit.

The CLI calls a plain `createClubFromPending()` (`worker/club-admin.js`); the
webhook and the self-serve endpoint both reach it through
`createClubForSubscriber()` (`worker/club-create.js`), which adds the
entitlement gate, the customer lookup and the idempotency the CLI does not need.

## When a customer has more than one subscription

It happens: a renewal fails for longer than the grace period, the buyer
subscribes again, and Stripe cancels the old subscription days later. There is
one entitlement record per buyer, so every subscription event lists all of the
customer's subscriptions and stores the one that is their plan now
(`projectCurrentSubscription`, `worker/entitlements.js`), whichever of them the
event is about:

1. `active` or `trialing`, one that renews before one set to cancel;
2. `past_due` within its grace period;
3. any other that was paid for once: the one that ended last;
4. a purchase that never went through (`incomplete`, `incomplete_expired`).

So a late event for the old subscription changes nothing, and an event about any
of them corrects a record that was wrong. If the list can't be read, the webhook
answers 500 and Stripe retries. Without `STRIPE_SECRET_KEY` there is nothing to
list, and the event is compared with the stored record instead.

## Keeping the club in step with the subscription

A club is the unit of Pro, so the buyer's entitlement record is only half the
answer. `applySubscription` therefore writes both: the user's record, and — via
`syncClubToSubscription` — the club's `status`, `currentPeriodEnd` and
`cancelAtPeriodEnd`.

`ver` is deliberately untouched: it tracks content, and moving it here would make
every device in the club re-fetch presets nothing changed.

Nothing else is needed for lapse to work. `clubEntitlement` already runs a club
record through the same `subscriptionGrantsAccess` as a user record, so these
three fields are enough for:

| Subscription | Club |
|---|---|
| `canceled` | Pro until `currentPeriodEnd`, then free |
| `past_due` | Pro for `currentPeriodEnd` + 7 days, behind the grace banner |
| renewed | Pro again, with nothing re-entered — no club data is ever deleted |

Before this, only `createClubFromPending` ever wrote those fields, so a club
stayed entitled forever no matter what happened to the subscription paying for
it. The device-side lapse handling had nothing to react to.

## Zoom Marketplace listing

Zoom requires a free version to remain (it does) and the listing to disclose
paid features. Update the listing text when Pro ships, alongside the privacy
policy (`apps/zoom-app/public/privacy.html`) and a terms/refund page.

**The listing is review-gated and needs lead time.** `docs/ZOOM_LISTING_PRO.md`
used to justify the `user:read:user` scope with "No email or profile data is
stored", and `club-pending:` makes that untrue: the buyer's billing address is
stored so the club's admin console can be reached by a mailed link after the
original officer has moved on. Both that document and the privacy policy are
updated; the Marketplace listing itself has to be re-submitted **before** this
ships, not alongside it.
