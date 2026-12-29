# Patron donations

From a "Buy me a coffee" click to a completed donation, in PostHog (project 295629), without
the supporter's name, email or note leaving Buy Me a Coffee (#249).

`worker/bmc-webhook.js` answers `POST /api/webhooks/buymeacoffee`. Buy Me a Coffee signs each
delivery; the Worker checks it, sends one event to PostHog and keeps one record per payment.

## Events

| Buy Me a Coffee | PostHog | Properties beyond the common ones |
|---|---|---|
| (a click on our link) | `cta_clicked` with `cta: patron` | `location` (`zoom-footer`, `footer`, `timer-footer`) |
| `donation.created` | `patron_donation_completed` | `coffee_count` |
| `donation.refunded` | `patron_donation_refunded` | `coffee_count` |
| `recurring_donation.started` / `.cancelled` | `patron_recurring_started` / `patron_recurring_cancelled` | `interval` (`month`, `year`) |
| `membership.started` / `.cancelled` | `patron_membership_started` / `patron_membership_cancelled` | `interval` |

Common to the server events: `amount` (as Buy Me a Coffee gives it; its sample is in major
units, 3 coffees at 5.0 are 15.0), `currency`, `provider: buymeacoffee`, `live_mode: true`,
`source: webhook`, `$host`. `distinct_id` is the payment (`bmc:donation:98765`) and no person
profile is made. The time is the payment's own.

Every other type is answered with 200 and left alone: `.updated` and `.paused`, shop extras,
commissions, the wishlist. So are dashboard tests (`live_mode: false`).

## Set up the webhook

1. Deploy the Worker with the route.
2. In Buy Me a Coffee, Integrations → Webhooks, create a webhook for
   `https://www.toastmusters.com/api/webhooks/buymeacoffee` with the six events in the table.
3. Copy its signing secret and give it to the Worker from the clipboard, so it is never shown:

   ```bash
   pbpaste | tr -d '\n' | npx wrangler secret put BMC_WEBHOOK_SECRET
   ```

   Rolling the secret in Buy Me a Coffee ends the old one at once: repeat this step right away.
4. On the webhook's page, **Send test event**. 200 with `"test":true` means the secret matches.

For dev, make a second webhook for `https://www.timer-dev.simple-tech.app/api/webhooks/buymeacoffee`
and add `--env dev`. Delete it after testing: it would receive live donations too.

| Answer | Meaning |
|---|---|
| 200 | recorded, or nothing to do (`duplicate`, `test`, `ignored`) |
| 400 | signed, but not a shape we know: compare with the [spec](https://cdn.buymeacoffee.com/assets/integrations/bmc-webhooks-openapi.json) |
| 401 | the secret does not match |
| 500 | the record could not be read or written; Buy Me a Coffee tries again, up to 4 times |
| 503 | `BMC_WEBHOOK_SECRET` is not set |

## Records

`bmc:<donation|recurring_donation|membership>:<id>` in the `PROFILES` KV: the currency, the
coffees or the interval, and for each event its time, amount and `counted` (whether PostHog
took it). They hold nothing about the supporter, so they have no expiry.

## Monthly check

Buy Me a Coffee turns a webhook off after 10 failed deliveries in a row, and emails the owner.

1. The webhook's page: still on, no failed deliveries.
2. The records, with amounts, in one listing:

   ```bash
   npx wrangler kv key list --binding PROFILES --remote --prefix bmc:
   ```

   `"counted": false` is a donation PostHog missed; the record has it.
3. Compare the month's count and total with the Buy Me a Coffee dashboard and with
   `patron_donation_completed` in PostHog.

Donations from before the webhook are only in the Buy Me a Coffee dashboard.

## Reading the numbers

- Conversion is `patron_donation_completed` divided by patron clicks, as two totals. It is not a
  PostHog funnel: a donation is not tied to the person who clicked, and someone who goes to the
  Buy Me a Coffee page directly can donate too.
- Break money down by `currency`; never add currencies together.
- Net is completed minus refunded. The spec does not say whether a refund can be partial, or
  whether `amount` would then be the part.
- The spec lists no event for a monthly renewal, and does not say whether the first monthly
  payment also sends `donation.created`. Check the first one by hand before adding recurring
  amounts to donations.
