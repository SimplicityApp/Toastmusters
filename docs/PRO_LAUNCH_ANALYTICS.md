# Pro launch analytics

How to read the Pro launch (Sunday 2026-12-20, moved from Wednesday 2026-12-23) in PostHog, project 295629: which event is
each step, what the server sends, and which insights to read. The insights in "Insights to
build" are on the dashboard **Pro launch: funnel, revenue and churn** (2539138, built
2026-12-21).

Use the project's **Filter out internal and test users** on every insight. It drops the
owner's and the test PC's persons (cohort 828786) and every event whose `$host` matches
`-dev\.` or localhost. The Worker puts `$host` (from `WEB_ORIGIN`) on its billing events for
this reason, so a test purchase on dev drops out like a dev page view.

## The funnel

| Step | Event | Sent by | Key properties |
|---|---|---|---|
| 1. Sees Pro (Zoom) | `upgrade_prompt_shown` | Zoom app | `source` (the door: `footer`, `sounds`, `card_images`, `card_sets`, `polls`, `agenda_ai`, `pro_launch`, …), `plan`, `plan_source` |
| 1. Sees Pro (web) | `account_page_viewed` | website | `signed_in`, `entry_source` |
| 2. Starts checkout | `checkout_started` | Zoom app, website | `source` (`web_account` on the web), `interval`, `named_club`, `club_id` (Zoom), `entry_source` (web) |
| 3. Pays | `subscription_started` | Worker (Stripe) | `interval`, `amount`, `currency`, `promotion_code`, `plan_scope`, `status` |
| 4. Keeps paying | `subscription_renewed` | Worker (Stripe) | `interval`, `amount`, `currency`, `promotion_code`, `plan_scope` |

`subscription_started` is the purchase. The Zoom app's `checkout_completed` only says the app
saw Pro arrive while the Upgrade dialog was open; it misses a buyer who closed the dialog,
and the website sends none. `checkout_failed` (both) and `checkout_open_failed` (Zoom) are the
drop-outs between steps 2 and 3 that the client can see.

## Server events (Stripe webhook)

Sent by `worker/billing-analytics.js` after the webhook has processed and remembered the
Stripe event, so PostHog being down never changes Stripe's 200.

| Event | Stripe event | Properties beyond the common ones |
|---|---|---|
| `subscription_started` | `checkout.session.completed` that bought a subscription | `interval`, `amount`, `currency`, `promotion_code`, `plan_scope`, `status`, `payment_status` |
| `subscription_renewed` | `invoice.paid` with `billing_reason: subscription_cycle` | `interval`, `amount`, `currency`, `promotion_code`, `plan_scope` |
| `subscription_payment_failed` | `invoice.payment_failed` | `interval`, `amount` (due), `currency`, `billing_reason` (`subscription_create`: the first payment; `subscription_cycle`: a renewal, grace starts), `attempt_count`, `will_retry`, `plan_scope` |
| `subscription_canceled` | `customer.subscription.updated` that schedules a cancellation; `customer.subscription.deleted` of one cancelled outright | `ends` (`period_end` or `now`), `ends_at`, `feedback` (usually null: see `subscription_cancel_reason`), `interval`, `plan_scope` |
| `subscription_cancel_reason` | `customer.subscription.updated` that records a reason; `customer.subscription.deleted` of one cancelled outright with a reason | `feedback` (Stripe's list: `too_expensive`, `unused`, `switched_service`, …), `interval`, `plan_scope` |
| `subscription_reactivated` | `customer.subscription.updated` that withdraws a scheduled cancellation | `interval`, `plan_scope` |
| `subscription_ended` | `customer.subscription.deleted` | `reason` (`cancellation_requested`, `payment_failed`, `payment_disputed`), `interval`, `plan_scope` |
| `subscription_refunded` | `charge.refunded` | `amount` (this refund, not the running total), `currency`, `full`, `reason`, `plan_scope` |

Common to all: `distinct_id` `zoom:<uid>` (the id both apps identify as, so a server event
joins the person's `checkout_started`), `$host`, `livemode` (false is Stripe test mode),
`stripe_event_type`. `amount` is in major units (59.99), so a sum is money. `interval` is
`monthly` or `yearly`. `plan_scope` is `club` when the subscription pays for a club, else
`personal`. Every buyer gets a club of their own at checkout (`createClubForSubscriber`), so
expect `club`: `personal` means that creation failed and the payment waits as a pending club
for the operator. `promotion_code` is the `promo_…` id, or null.

Never sent: an email address, a name, the buyer's typed club name, Stripe's free-text
cancellation `comment`.

The customer portal schedules a cancellation first and records the reason the buyer picked
in a second update a moment later (seen on dev, 2026-12-17), so `subscription_canceled`
rarely has `feedback`. Read reasons from `subscription_cancel_reason`, which is sent once
for each reason Stripe records, in whichever update it comes.

Every server-side event (these, the `plan` `$set`, sign-in and poll events) carries
`$geoip_disable: true`. It is sent from the Worker, whose address is Cloudflare's: with GeoIP
on, PostHog moved each person to a US data centre. People are placed by their own browser
events, so break down by country on those, not on server events. Each event's uuid is derived from the Stripe event id and its time is
the Stripe event's, so a redelivery records nothing twice.

`invoice.paid` and `charge.refunded` must be on the Stripe endpoint ([BILLING.md](./BILLING.md),
one-time setup, step 3). They were added to the live and test endpoints on 2026-12-21.

## Person properties

Set server-side by `worker/plan-property.js` (#245) on the person `zoom:<uid>`:

| Property | Values |
|---|---|
| `plan` | `pro` or `free` |
| `pro_source` | `personal` (they pay: their own subscription, which also gives them the club they share), `club` (Pro through a club someone else pays for), `grant` (a hand comp); null on free. So `personal` counts buyers and `club` the members they brought, even though the account page tells a buyer they are on Pro through their club |
| `pro_status` | `active`, `trialing`, `past_due`, `canceled` (still Pro until the paid period ends), `granted`; null on free |

Set when: the Stripe webhook applies a subscription (the buyer and every member of the club
it pays for), an account joins a club, leaves it, or an admin removes or blocks it. Not set by
a grant written with wrangler, or by a past-due grace running out: both show at the next
change. Dev and production share persons (a Zoom uid is the same account in both apps), so
dev sets `dev_plan`, `dev_pro_source` and `dev_pro_status` instead.

## Errors

Both apps send uncaught errors and unhandled promise rejections as `$exception`
(posthog-js exception autocapture; console errors stay off). The Zoom app sends them through
`/api/relay` like every other event (#195): the SDK fetches its exception code from the
relay's `/static/`, so Zoom for Windows sees no new host. Before sending, `before_send`
(`packages/shared/exceptionScrub.js`) replaces email addresses, quoted text and URL query
strings in the message, the stack frames and `$current_url`. Read them in PostHog's Error
tracking. Stack traces are minified until source maps are uploaded. The static pages
(`/pro`, the guides) do not capture exceptions.

## Attribution

- `source` on `checkout_started` is the door the buyer used.
- `entry_source` on the website's `account_page_viewed` and `checkout_started` is the link
  that brought them to the site in the last 7 days: `?source=<slug>` on the link, else
  `utm_campaign`, else `utm_source`. Put `?source=` only on links from outside the site (the
  launch email: `?source=email_pro_launch`); a link between our own pages would replace it.
  `apps/web/src/utils/entrySource.js` and `apps/web/public/site-analytics.js` keep it.
- `subscription_started` has no `source`: checkout does not put one in the Stripe metadata.
  Join by person, which is what a PostHog funnel does.

## Insights to build

All with test users filtered out. Built 2026-12-21 on dashboard 2539138; item 6 is two
insights there (churn counts, and cancellation reasons by `feedback`), and item 8's spike
alert is not set up yet.

1. **Pro funnel, Zoom:** funnel `upgrade_prompt_shown` → `checkout_started` →
   `subscription_started`, 14-day window, broken down by `source`.
2. **Pro funnel, web:** funnel `account_page_viewed` → `checkout_started` →
   `subscription_started`, 14-day window, broken down by `entry_source`.
3. **New subscriptions:** trend, weekly count of `subscription_started`, broken down by
   `interval`. (`plan_scope` is nearly always `club`; a `personal` one is a pending club to
   create by hand.)
4. **Revenue:** trend, weekly sum of `amount` on `subscription_started` (A) and
   `subscription_renewed` (B) minus `subscription_refunded` (C), formula `A + B - C`. One
   currency (CAD); break down by `currency` if a second appears.
5. **Launch offer:** `subscription_started` broken down by `promotion_code`.
6. **Churn:** weekly `subscription_canceled` by `ends`; `subscription_cancel_reason` by `feedback`;
   `subscription_ended` by `reason`; `subscription_payment_failed` and
   `subscription_reactivated` counts.
7. **Pro users:** weekly unique users of `timer_started`, broken down by person property
   `plan`, then by `pro_source` (buyers, members they brought, comps).
8. **Errors:** daily `$exception` count by `$os` and by `$host`, with an alert on a spike;
   Error tracking for the issues themselves.
