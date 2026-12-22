# Feature flags — releasing Pro, clubs and web sign-in

A release flag answers one question: **is this code path switched on yet?** It
is not entitlement. Whether someone is paying stays in
`worker/entitlements.js`, and a flag never grants Pro to anyone. A flag only
decides whether unfinished work is visible at all. That lets the work merge to
`master` dark, be turned on for named accounts in production without a deploy,
and then be widened.

PostHog owns the flag definitions and the targeting, so a flag is flipped in its
dashboard. The Worker (`worker/flags.js`) owns the evaluation and the fallback.
The browser never asks PostHog about a flag.

## How it fits together

```
POST /api/zoom/session  (Zoom app, once per app load)
GET  /api/me?flags=1    (web app identity call, once per page load)
  → resolveFlags(env, { uid })
      FLAGS_FORCE "1" / "0"      → every flag on / off, PostHog not asked
      no POSTHOG_API_KEY         → FLAG_FALLBACKS
      edge cache hit (60 s)      → cached answer
      POST https://us.i.posthog.com/flags?v=2  { api_key, distinct_id }
        ok                       → declared keys only, cached 60 s
        any failure              → FLAG_FALLBACKS (not cached)
  → { …, flags: { pro, contact_capture } }
  → packages/shared/flags.js (setFlags, known = true) → useFlag(key) → UI

Server gates: flagEnabled(env, key, { uid }) → bare 404 when off
```

- **Distinct id.** `zoom:<uid>`, the same id both apps already identify with in
  PostHog. One condition therefore targets a person in the Zoom app and on the
  web at once. A caller with no uid (a Zoom guest, a signed-out browser, a club
  device with no Zoom identity) is asked about as the literal id `anonymous`.
- **Once per session.** Only the two identity calls resolve flags.
  `refreshEntitlement` and `waitForPro` poll bare `GET /api/me`, which carries
  no `flags` and makes no PostHog request. The client store has no polling and
  no focus listener, so a flag never changes under someone mid-meeting.
- **Never fails closed.** A timeout (1.5 s), a 5xx, a malformed body, a network
  error or a `quotaLimited` answer all return the checked-in `FLAG_FALLBACKS`.
  A failure is logged as `flags: falling back to checked-in values: …` and is
  not cached, so the next session retries.
- **The key.** `/flags` takes the public project key, which is the existing
  `POSTHOG_API_KEY` secret that `worker/zoom-webhook.js` already uses for
  capture. There is no new secret. The Worker calls PostHog's ingestion host
  directly, not the browser's `e.simple-tech.app` proxy.
- **UI gating.** `useFlag(key)` returns `{ enabled, known }`, shaped like
  `useEntitlement`. A gated control renders only when
  `flagsKnown && enabled`, so it never appears and then vanishes. A whole web
  page is gated at its route instead, with `<FlagGate flag="pro">` in
  `apps/web/src/App.jsx`: the page is not mounted until the flag is known and
  on, and is the not-found view while it is off.

## The flags

The flags are `pro`, `contact_capture`, `sounds`, `new_look`, `polls`, `polls_zoom`,
`agenda_ai`, `roles_ai`, `readout_lane` and `color_frame`, declared in `FLAG_FALLBACKS` in `worker/flags.js`, each with a `removeBy` date in a
comment. Every fallback is `false`: the safe value, not the current one. **Each
must exist in PostHog before it can be turned on in production**; until then the
fallback applies.

`polls` gates meeting polls: the Zoom app's **POLL** tab and `POST /api/polls`
(after the session check, so no session is still 401). Voting, the vote page
`/vote/<id>` and the club poll template are not gated: with the flag off no
poll can be opened to vote in. Each poll carries a results visibility chosen
by its owner (`private`, `after_close`, the default, or `live`) that decides
what `GET /api/polls/<id>/outcome` shows voters; it is not a flag.

`polls_zoom` gates the native Zoom poll's Worker route (`POST /api/polls/zoom`)
only. The POLL tab stopped offering **Create as Zoom poll** on 2026-11-28,
after comparing with Polly: it needed Zoom Pro, a scheduled meeting and
in-client OAuth, and voting in the app or on the link already covers the
meeting. With the flag on, nothing in the app reaches the route. Keep it off in
production; turning the button back on would also need Zoom's review of
`meeting:write:poll`, `meeting:read:meeting` and `meeting:read:list_poll_results`.

`agenda_ai` gates AI agenda import (Pro, #111): **Read with AI** for a pasted
agenda no format matches, **Upload a photo or file**, and `POST /api/agenda/import`
behind them (after the session check, so no session is still 401; then Pro, so
a free account gets 402). The controls show only while `agenda_ai` and `pro` are
both on: locked with an upgrade link on a free plan, usable on Pro. The single
paste box that reads a pasted agenda by itself is not flagged. The
route needs the `AI` binding (Workers AI) and falls back to `OPENROUTER_API_KEY`'s
free models; with neither it answers 503. To try it on dev, deploy
`FLAGS_FORCE "1,new_look=0"`.

`roles_ai` gates reading roles with AI in **Bulk edit roles** (Pro, #241):
**Read with AI** for a text not in the simple format (`Name: green / yellow /
red`), **Upload a photo or file**, and `POST /api/roles/import` behind them
(after the session check, so no session is still 401; then Pro, so a free
account gets 402). The controls show only while `roles_ai` and `pro` are both
on: locked with an upgrade link on a free plan, usable on Pro. Bulk edit roles
itself, and the simple format it reads on the device, are not flagged. The
route uses the agenda import's models, `AGENDA_AI_*` vars and budget
(`worker/ai-read.js`): a role read and an agenda read count against the same
6 a minute and about 50 a day per account. It is its own flag so the two can
ship apart. To try it on dev, deploy `FLAGS_FORCE "1,new_look=0"`.

`readout_lane` gives the time readout its own lane to Zoom in Timer + Camera
(#266, `foregroundLane` in `apps/zoom-app/src/utils/zoomSdk.js`). Off, the
per-second readout push waits in one queue with the card changes, so at every
green, yellow and red the time on the video stops for as long as Zoom takes to
apply the card: about 2 s on Zoom for Windows. On, the readout keeps updating
while the card is on its way; removals still wait for the readout to land, so
nothing is left on the video. It changes no screen in the app, only when the
two calls reach Zoom. Turn it on for the Windows test account first, then
compare `readout_lag_ms_max` on `card_color_applied` by its `readout_lane`
property before widening it.

`color_frame` shows the new colour as a frame around the video at green, yellow
and red, from the moment the threshold is reached until Zoom has applied the
card (`colorFrame` in `apps/zoom-app/src/utils/zoomSdk.js`). It is for Timer +
Camera over one of our cards; Timer Only and an organizer whose own background
is a video are unchanged. It turns the readout lane on as well, whatever
`readout_lane` says, because the frame rides that lane. While a frame is up,
each per-second push is the full camera frame rather than the cropped readout.
Zoom places that layer 1:1 on the camera picture but reports the camera size
only when it changes, so until it has done so since the app opened
(`camera_reported` on `card_color_applied`), the colour is a bar across the top
edge instead, which is right at any size.
On a Mac it gains little, since Zoom applies a card there in about 0.2 s: the
colour shows after 134 ms (p50) rather than 168, but the whole card lands about
0.1 s later, because encoding the frame holds up the card's own call. Windows,
where a card takes seconds, is what it is for, and is not measured yet.
Turn it on for the Windows test account first, then compare `color_frame_ms`
with `total_ms` on `card_color_applied`: the colour was on the video after the
smaller of the two.

`contact_capture` gates one thing: the Zoom app asking Zoom for an
authorization code (`zoomSdk.authorize`) so the Worker can save the user's Zoom
email and name (`apps/zoom-app/src/components/ContactCapture.jsx`,
`worker/contact.js`). It is a UI-only gate. `POST /api/zoom/contact` is not
gated, because without the flag the app never has a code to send. The browser
doors that save the same record (install/re-add and web sign-in) are not
flagged at all. It is also an example of [a Zoom capability that is approved
but dark](#zoom-capabilities-approved-but-dark): the app needs `authorize` and
`onAuthorized` from the Marketplace as well as the flag. To try it in
production, create `contact_capture` in PostHog and target yourself as in
[Turning a flag on](#turning-a-flag-on-for-yourself-in-production); the
measured funnel is in `docs/ZOOM_LISTING_PRO.md`.

`pro` covers billing, web sign-in, clubs, and whether the app treats a Pro plan as
Pro at all. They are all Pro features that launch together, so one switch covers
them.

| Surface | 404 / hidden while `pro` is off (or, in the UI, unknown) | Never gated |
|---|---|---|
| Billing | `POST /api/billing/checkout`, `POST /api/billing/portal` (after the session check, so no session is still 401). Zoom: the Footer **Upgrade**/**Pro** button and the **Upgrade to Pro** link in Card images, which are the Upgrade modal's only doors. Both apps: **Manage billing** on the club banner. Web: the plan section on `/account` | `GET /api/billing/checkout-status`, the Stripe webhook, the success/cancel pages, entitlement itself |
| Web sign-in | `GET /api/auth/zoom/start`. A sign-in callback on `/oauth/redirect` falls through to the install page instead, so Marketplace installs keep working. Web: **Sign in** in the account menu, the signed-out card on `/account` | `POST /api/auth/logout` |
| Pro in the UI | `useEntitlement().isPro` in both apps is the plan **and** `pro`, so every Pro feature in the app reads a Pro plan as free while `pro` is off: Sounds shows the "Pro feature" lock (not "coming soon"), Card images says images stay in this browser, the account menu says Account. `known` waits for the flags as well as the plan | the server, which keeps keying on `entitled`: a paying user's sync, card backups and club archive carry on. Club surfaces that read the club record (`club.entitled`): the badge, presets, the archive |
| Clubs | `/api/club/activate`, `/create`, `/magic-link` and `/manage`, whatever the method, checked before anything else so even an unauthenticated create is 404. Zoom: the code field and **Set up my club**, inside the Upgrade modal. Web: the setup card and code field on `/account`; `/club/admin`, `/club/manage` and `/pro/:code` are the not-found view (`FlagGate`) | `GET /api/club` (the daily refresh), presets, the card set (`cards/*`), `meetings/*` (including queued speeches), the admin routes, `manage/signout`, `/api/club-assets/*` |

A refusal is a bare 404, the same as any unknown URL. The reason is logged
server-side only, as `flag off: pro <route>`, so it shows in
`wrangler tail` and nowhere on the wire.

Measuring the launch once `pro` is on (the funnel from `upgrade_prompt_shown` to
`subscription_started`, the server-side subscription events, the `plan` person
property and the insights to build) is in
[PRO_LAUNCH_ANALYTICS.md](./PRO_LAUNCH_ANALYTICS.md).

### Caveats

- **Turning `pro` off stops new club joins, not existing clubs.** A blanket 404
  would evict club devices: `refreshClub` reads a 404 from `GET /api/club` as a
  spent credential and leaves the club, and the speech outbox drops a queued
  speech on any 4xx. So only the doors are gated. A device that already holds a
  club token keeps its club, its presets and its archive. A true kill switch
  for existing clubs is out of scope.
- **A club device with no Zoom identity resolves as `anonymous`.** The club
  doors read a session when one rides along (the Zoom app's bearer, a web
  cookie), and otherwise use the anonymous position. So a guest device, a
  signed-out browser on `/pro/:code`, and a mailed admin link opened without a
  web session all follow the **everyone** condition, not your per-account one.
  Single-account targeting of clubs only works from an identified session.
- **Web sign-in is effectively everyone-or-nobody.** The person signing in is
  signed out by definition, so the start and the callback are both evaluated as
  `anonymous`. Targeting `zoom:<your-uid>` alone never shows you the link. To
  try it in production, add a condition for `distinct_id` = `anonymous` at
  100%, sign in, then remove it. The session lasts 30 days, and while it
  exists the web app resolves `pro` under your uid. During that window (plus up
  to 60 s of cache) every signed-out visitor and Zoom guest is on the anonymous
  position too: they see the sign-in link, and the doors into a club
  (`/pro/:code`, the code field, a mailed admin link) open for them. Billing
  does not, because checkout needs a session and is evaluated by uid.
- **Guests never join a partial rollout.** Every uid-less caller shares the one
  `anonymous` id, so a percentage rollout puts all of them in or all of them
  out together. Treat the anonymous position as on only at 100%.

### `new_look` (design B)

Design B is the redesigned Zoom panel (plan 13): one timer card, a "Look & sound" section of
sheets and the ⋯ menu. **Until January 30 it is opt-in** (the owner's call, 2026-12-07): today's
panel stays the default for everyone, flag or not, and `new_look` decides who is offered "Try
the new look". On January 30 design B becomes everyone's panel; that is a code change of its
own (step 4 below), and the banners announce the date (`NEW_LOOK_FOR_EVERYONE_ON` in
`apps/zoom-app/src/hooks/useNewLook.js`).

UI only: no endpoint reads the flag, and the code that talks to Zoom is shared with today's
panel (`useLiveTimer`), so turning it off puts everyone back on today's panel at their next
open with nothing lost. The Zoom app remembers its last answer per device
(`toastmaster_new_look_last`) so the new look does not flash the old one while flags load.

While `new_look` is on:

- **Today's panel** opens with its own banner (`components/OldLookBanner.jsx`): "A more modern
  look is ready. Try it now: it becomes everyone's timer on January 30.", with **Try the new
  look**, **Take the tour** (today's panel's tour) and an ×. It takes the place of the
  pre-launch "Coming soon" announcement and of the "New here?" note, for every device on
  today's panel except one that went back (that one has the note below).
- **Try the new look** sets `toastmaster_new_look_choice` to `new`, and `useNewLook` draws
  design B where `new_look` is on **and** the choice is `new`. Turned off, the flag sends every
  device that tried design B back to today's panel; the choice is kept for if it comes back on.
- **Design B** opens with its own banner (`b/NewLookBanner.jsx`): "The new look is in. A
  cleaner, more modern timer, for everyone from January 30.", with **Learn more** (the guided
  tour, below), **Revert to old look** and an ×. ⋯ also has **Back to the old look**, so
  closing the banner never leaves a device there.
- **Going back** sets the choice to `old`. Today's panel then shows "Old look: you switched back
  on this device, until January 30. Use the new look" (`components/OldLookNote.jsx`), which
  sets it to `new` again.

Rollout, in order:

1. `new_look` exists in PostHog, off (created 2026-12-07 at 0%).
2. Target your own `zoom:<uid>`, try the new look, and run `e2e/zoom-client/new-look.md` in
   production with `pro` still off (the mix most users will get first).
3. Everyone: the offer reaches every device on today's panel; watch the try rate, the share who
   go back, `tab_viewed` (`look: 'b'`), `more_menu_opened` and support mail. Guests follow the
   anonymous position, so they see it only at 100%.
4. On January 30, make design B the default (`useNewLook`), then retire the flag (below):
   delete today's panel (`ClassicShell`, `LiveTab`, `Footer`, `NavTabs`, the dialogs' classic
   branches) once it has been gone for a release.

On dev, `FLAGS_FORCE "1"` turns `new_look` on, so today's panel shows the offer; deploy
`"1,new_look=0"` for today's panel without it.

The guided tour (`components/GuideTour.jsx`, steps in `components/guideSteps.js`) is in both
looks: it dims the panel and circles one part at a time with a card saying what it is (six
steps on design B, five on today's panel). Design B starts it from Learn more and from
⋯ → Take the tour; today's panel from its banner (or, with `new_look` off, a one-time "New
here?" note, `components/GuideWelcome.jsx`, for a device that has never finished a speech) and
from the end of the LIVE tab's display menu. It is not behind a flag of its own.

It also starts by itself, once, for someone new (`hooks/useGuideAutoStart.js`), only when both
checks say new: the app's first open on this device (`utils/firstOpen.js`, imported first in
`main.jsx`: storage held no `toastmaster_*` or PostHog `ph_*` key) and an account the Worker
has never seen (`POST /api/zoom/first-open`, kept as `seen:zoom:<uid>` in PROFILES by
`worker/seen.js`). Signed in, not a guest, timer idle; any doubt (a KV error, unreadable
storage, no answer in 5 s) answers no. It costs sign-in nothing: `/api/zoom/session` does none
of it, and the check is one request after the session answers, made only on a device's first
open (a used device never makes it). The start-up storage scan takes microseconds. The accounts
PostHog knew before the record existed are seeded with `scripts/seed-seen-accounts.mjs` (dry
run by default; `--apply`, `--env dev`; production only with the owner's OK). Gaps: an account
that used the app only before 2026-09-07 (when the app started identifying users) gets it once
on a fresh device, and so does a newer account whose first open was on a used device (only a
first open records the account); a new account on a used device does not get it, and keeps the
"New here?" note.

PostHog, all with `surface: 'zoom'`:

| Event | When | Properties |
|---|---|---|
| `new_look_banner_shown` | the banner draws (once per panel open) | |
| `new_look_learn_more_clicked` | Learn more | |
| `guide_opened` | the tour starts, in either look | `look` (`new`, `classic`), `source` (`banner` on either look's banner, `welcome`, `menu`, `auto` when it started by itself) |
| `guide_closed` | the tour ends | `look`, `source`, `step` reached, `steps`, `completed`, `how` (`done`, `close`, `escape`, `empty`) |
| `guide_welcome_shown` | "New here?" draws, today's panel (once per panel open) | |
| `guide_welcome_dismissed` | that note's × | |
| `new_look_reverted` | Revert to old look, or ⋯ → Back to the old look | `source` (`banner`, `more_menu`), `took_tour` (banner only) |
| `new_look_try_shown` | "A more modern look is ready" draws on today's panel (once per panel open) | |
| `new_look_tried` | Try the new look | `source: 'old_look_banner'`, `took_tour` |
| `new_look_try_dismissed` | that banner's × | `took_tour` |
| `new_look_banner_dismissed` | the banner's × | `took_tour` |
| `new_look_restored` | Use the new look, on today's panel | `source: 'old_look_note'` |
| `old_look_note_dismissed` | that note's × | |

Revert and restore also set the person property `new_look_reverted` (true / false), so
"persons where `new_look_reverted` = true" counts who is on the old look by choice right now,
while the events count the clicks; a try sets `new_look_tried: true`, and a tour that started by
itself sets `first_open_auto_tour: true`. Learn-more rate:
`new_look_learn_more_clicked` over `new_look_banner_shown`, unique persons. Try rate:
`new_look_tried` over `new_look_try_shown`.

Dashboard: PostHog → [New look: banner, tour and reverts](https://us.posthog.com/project/295629/dashboard/2471752).
Production Zoom app only: every tile leaves out `$host` containing `timer-dev` and the
project's test-account filter (localhost). Top row: saw the banner, Learn more rate, revert
rate (last 30 days), and people on the old look now (their last choice was a revert, all
time); then the weekly responses, where design B's tour ended (`guide_closed` with
`look = new`, by `step` and `how`), reverts by `took_tour`, and tours started in either look
(`guide_opened` by `look` and `source`). Then the try rate (`new_look_tried`
over `new_look_try_shown`) and the share who went back after a try (`new_look_reverted` over
`new_look_tried`); "on the old look now" counts a try as choosing the new
look.

## Finding your uid

- **PostHog → Persons**, search `zoom:`. The Zoom app identifies as
  `zoom:<uid>` on every identified load (see Step 1b of
  [ZOOM_TEST_PLAN.md](./ZOOM_TEST_PLAN.md)). This works even while `pro` is
  dark.
- **`GET /api/me`** in a browser signed in on the web app. The first field is
  `uid`. Add `?flags=1` to also see what the Worker resolved for you.

Use the part after `zoom:` as the uid. PostHog conditions use the full
`zoom:<uid>`.

## Turning a flag on for yourself in production

1. PostHog (the project `POSTHOG_API_KEY` belongs to) → **Feature flags** →
   **New feature flag**. The key must be exactly the one in `FLAG_FALLBACKS`
   (`pro`). Boolean, not multivariate.
2. Release conditions:

   ```text
   Condition 1:  distinct_id  is any of  zoom:<your-uid>, zoom:<tester-uid>   → 100%
   Condition 2:  everyone                                                     →   0%   ← widen this
   ```

3. Save. A fresh app load or page load picks it up within about 60 s (the
   per-id edge cache, per Cloudflare location). An already-open Zoom webview or
   page keeps the answer it loaded with until it reloads.
4. Check it: the Zoom app shows **Upgrade**, or `GET /api/me?flags=1` shows
   `"pro": true`. A second account still sees nothing.

**Widening** is Condition 2: raise the percentage, then set it to 100% for
everyone. Guests and signed-out visitors follow Condition 2 only, and only
reliably at 100% (see the caveats).

**Turning it off** needs no build: set Condition 2 to 0% and remove Condition 1,
or disable the flag. New sessions go dark within about 60 s. A flag missing
from PostHog, or a PostHog outage, falls back to `false`, which is the same as
off.

## `FLAGS_FORCE` per environment

`FLAGS_FORCE` short-circuits PostHog entirely, in the same way
`ENTITLEMENT_ENFORCE` differs between the two `wrangler.jsonc` blocks. It is
declared in both blocks, because `vars` are not inherited.

| Value | Effect |
|---|---|
| `"1"` | Every declared flag on. No PostHog request. |
| `"0"` | Every declared flag off. No PostHog request. |
| `"<key>=1"` / `"<key>=0"` | That one flag on / off; every other flag asked of PostHog as usual. |
| `"1,new_look=0"` | A base and per-key entries, comma-separated, read left to right: here every flag on except `new_look`. No PostHog request. |
| `""` or unset | Ask PostHog (or the fallbacks, if `POSTHOG_API_KEY` is missing). |

An unknown key or a malformed entry forces nothing. Per-key entries let a test run
pick the mix production has, for example `"1,pro=0"` (Pro still dark, everything
else on), or keep the shipped panel while `new_look` is on elsewhere
(`"1,new_look=0"`). `worker/flags.test.js` fails if production's value forces any
flag on.

| Where | Value | Why |
|---|---|---|
| Production (top-level `vars`) | `""` | Always asks PostHog. `worker/flags.test.js` fails if this ever forces a flag on (`"1"`, or any `<key>=1`), which would light dark features up for everyone. |
| Dev (`env.dev.vars`) | `"0"` | Dev runs the dark path, as production does for anyone a flag has not reached, and spends none of the free quota. A run that needs features on deploys `"1"` (or `"1,new_look=0"` for today's panel), as its spec's `needs` says, or `""` to test the real PostHog round trip. Restore `"0"` and redeploy afterwards. From 2026-12-10 to 2026-12-21 dev ran `"1,new_look=0,polls_zoom=0"` for the Zoom Marketplace review. |
| Local (`npm run cf:dev`) | set in `.dev.vars` | `wrangler dev` runs **without** `--env dev`, so it reads the production block (`""`). With no `POSTHOG_API_KEY` in `.dev.vars` every flag is at its fallback, so every gated feature is hidden. Put `FLAGS_FORCE=1` in `.dev.vars` to see them, or `FLAGS_FORCE=0` to check the dark path. `.dev.vars` overrides `vars`. |

**Dev and prod share one PostHog project**, and a `zoom:<uid>` is the same id in
both. So while dev's `FLAGS_FORCE` is cleared, a condition that targets you
turns the feature on for you in production too. Keep dev forced (`"0"`, or `"1"` during a run) except while
testing the round trip.

Changing `FLAGS_FORCE` on a deployed Worker is a redeploy
(`npm run cf:deploy:dev`). Flipping a flag in PostHog is not.

## Adding a flag

1. Declare it in `FLAG_FALLBACKS` (`worker/flags.js`) as `false`, with a
   comment saying what it gates and a `removeBy` date.
2. Gate the server first. Put `flagEnabled(env, '<key>', { uid }, ctx)` in the
   endpoint and answer `notFound()` when it is off, with a
   `console.log('flag off: <key>', route)`. Do not gate an endpoint whose 404
   a client reads as a final answer (see the caveat about existing clubs).
3. Gate the UI with `useFlag('<key>')`, rendering only when
   `known && enabled`, beside any entitlement `known` gate already there. Gate a
   whole web page at its route with `<FlagGate flag="<key>">` instead of inside
   the page.
4. Add the endpoint to the gated-endpoint table in `worker/flags.test.js`, in
   both positions, and give each gated component a test for "hidden while
   unknown", "hidden when off" and "shown when on".
5. Create the flag in PostHog before you rely on it. Until it exists, the
   fallback (`false`) applies everywhere.

`worker/flags.test.js` scans `worker/**/*.js` and `apps/*/src/**/*.{js,jsx}`
(excluding tests). It fails if the code reads a key that `FLAG_FALLBACKS` does
not declare, or if `FLAG_FALLBACKS` declares a key nothing reads.

## Retiring a flag

The order matters, and no test can check the PostHog side:

1. In PostHog, set the flag to everyone at 100% and let it run.
2. **Delete the code reference and ship it to production.** Remove the key from
   `FLAG_FALLBACKS`, every `useFlag`/`flagEnabled` call for it, and its rows in
   `worker/flags.test.js`. The source scan makes you do these together.
3. **Then delete the PostHog flag.**

The other way round, a released feature goes dark: while code still reads the
key, a deleted PostHog flag falls back to `false`. A PostHog flag left behind
after the code is gone is harmless, because nothing reads it.

Do not retire a flag by changing its fallback to `true`. The test that every
fallback is `false` refuses that.

## Zoom capabilities: approved but dark

Adding an API under **Features → Zoom App SDK → Add APIs** propagates to every
client on its next `config()`, with no re-consent (see
[ZOOM_AUTH_AND_REDIRECTS.md](./ZOOM_AUTH_AND_REDIRECTS.md#what-forces-users-to-re-consent--and-what-does-not)).
Without a flag, the feature that uses it lights up for everyone the moment Zoom
approves. With one, the release moment is ours:

1. Add the capability to `USED_SDK_APIS` in `apps/zoom-app/src/utils/zoomSdk.js`
   and call it through the usual `isApiAvailable` path. Always request it: until
   Zoom grants it, it lands in `unsupportedApis` and the feature degrades as any
   other missing capability does. Do not make the `config()` list depend on a
   flag, because that would weaken the `USED_SDK_APIS` source-scan test.
2. Declare a flag for the feature and wrap its UI in `useFlag`, as in
   [Adding a flag](#adding-a-flag). Merge to `master` dark.
3. Submit to Zoom and add the API in the Marketplace whenever it suits you.
4. When Zoom approves, the capability is available but the feature stays dark.
   Target yourself in PostHog, check it in the real client, then widen.
5. Retire the flag once it has been on for everyone for a while.

A capability granted mid-session becomes available at once, because
`handleMyUserContextChange` re-runs `configureZoomSdk()`. The feature still
follows the flag the webview loaded with. That is correct, but worth knowing
while debugging.

## Testing

```bash
source ~/.nvm/nvm.sh && nvm use 22
npx vitest run worker/flags.test.js   # resolver, FLAGS_FORCE, cache, gates, source scan, wrangler guard
npm test                              # the whole workspace
```

Run the tests under **Node 22**. Node 26 breaks jsdom `localStorage` for the
whole suite. No CI runs these tests; they only run when someone types
`npm test`.

The end-to-end check on dev, against the real PostHog:

1. Create the `pro` flag in PostHog as in
   [Turning a flag on for yourself](#turning-a-flag-on-for-yourself-in-production).
2. Clear `FLAGS_FORCE` in `env.dev.vars` and `npm run cf:deploy:dev`.
3. In the real Zoom client, your account sees **Upgrade** and a second account
   does not. Toggle the flag in PostHog: a fresh app load reflects it within
   about 60 s.
4. Restore `FLAGS_FORCE` to `"0"` and redeploy.
