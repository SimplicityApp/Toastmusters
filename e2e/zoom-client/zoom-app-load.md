---
id: zoom-app-load
title: The Zoom app loads from the zoom host, and its bundles come from the webview's cache
status: current
covers:
  - apps/zoom-app/index.html
  - wrangler.jsonc
automated:
  - worker/routing.test.js
needs:
  - dev deployed
  - the test device signed in and the dev app approved (the usual state)
  - Workers Observability for `toastmaster-timer-dev` in the user's Chrome (ZL-04's evidence;
    `tail.sh` drops a cold open's requests)
verified_at: a95bc21
verified_on: 2026-12-20
---

# The Zoom app loads from the zoom host, and its bundles come from the webview's cache

How the Zoom client gets the app: the `zoom.<domain>` host answers every path with the Zoom
SPA shell, stamped with the launch marker (`worker/index.js`, `routeAssets` and
`fetchZoomShell`), and the shell pulls content-hashed chunks from `/zoom/assets/` (16 on a cold
open of the LIVE tab, of about 50 in the build).
Since `fix/asset-cache-hits` the Worker fetches the shell by its clean URL (`/zoom/`, not
`/zoom/index.html`, which the asset store answers with a redirect) and sends the hashed chunks
as `public, max-age=31536000, immutable`; the shell's icon is an empty `data:` URL, so the
client no longer asks for `/vite.svg` (which the zoom host answered with the whole shell).

`worker/index.js` is not in `covers`, for the reason `timer-sounds` gives: every Worker change
would drift this spec. A change to the zoom host's routing or headers there is still this
spec's business: review it against these steps.

## Purpose
Catches an app that no longer opens in Zoom after a change to how the shell or its bundles
are served (a redirect the embedded browser does not follow, a shell without its launch
marker, a cached 404 for a chunk), and a webview that ignores the bundles' cache headers and
fetches every chunk again on each open.

## Steps

### ZL-01 · auto · The shell, in one asset request, with its launch marker
Do: `curl -s -D - https://zoom.timer-dev.simple-tech.app/ -o shell.html`, then read `shell.html`.
Expect: `200`, `cache-control: no-store`, no `location`; the body has
`<meta name="zoom-launch" content="browser">` and `<link rel="icon" href="data:," />`, and no
`href` to `/vite.svg` (the comment above the icon names it; that is fine).
Evidence: the headers and the grep, in the run log.
2026-12-10 on 17fcae8 (dev 7bf75fb8): pass. `200`, `no-store`, no `location`; the launch marker and the
`data:` icon; no `href` to `/vite.svg`. Log: test-runs/2026-12-10-asset-cache-hits/run.md.
2026-12-20 in production on a95bc21 (#278, launch day, the December version activated): pass on
`https://zoom.timer.toastmusters.com/`. `200`, `no-store`, no `location`; the launch marker and the `data:` icon;
no `href` to `/vite.svg`; `tt-settings-move` = `restore`; the `zoom-install-url` meta names
`https://www.toastmusters.com/oauth/redirect`. Log: test-runs/2026-12-20-launch-step3-prod/run.md.

### ZL-02 · auto · Hashed chunks are immutable, a missing one is not
Do: take one `/zoom/assets/index-*.js` path from `shell.html`; `curl -s -o /dev/null -D -` it on
the zoom host, the same file as `/assets/index-*.js` on the zoom host, and a made-up
`/zoom/assets/index-gone.js`.
Expect: the two real paths: `200` and `cache-control: public, max-age=31536000, immutable`. The
made-up one: `404`, and no `immutable`.
Evidence: curl headers.
2026-12-10: failed on 8925aa7 (dev 76825a08): the made-up chunk got the Zoom shell, `200` and `immutable`,
because the Zoom fallback answered every missing `/zoom/...` path with the shell. Fixed in 17fcae8 (a
missing `/zoom/assets/` chunk is a 404); passes on 17fcae8 (dev 7bf75fb8): the real chunk `200` and
`immutable` on both paths, the made-up one `404` with `max-age=0, must-revalidate` on the zoom and www
hosts, and a deep link still gets the shell.

### ZL-03 · auto · The app opens in the meeting and drives the video
Do: in the test meeting, open Toastmasters Timer from Apps (a cold open: close it first if it is
open). Start any role's timer and let it reach its first card, then Reset.
Expect: the panel renders within 5 s with no connection notice; the virtual background shows the
timer card; Reset clears it.
Evidence: snap of the panel and the video; the Worker's Observability for the zoom host in that
minute: `GET /` 200 and the `/zoom/assets/*` chunks 200, no `/vite.svg`, no `/favicon.ico`.
2026-12-20 in production on a95bc21 (Zoom for Mac, the production app now loading from
`zoom.timer.toastmusters.com`): pass. Cold open (the device's first on the new host): "One moment…", then the
panel at +3 s with no notice; the owner's TEST role (1:30 green) put the blue card, then GREEN at 1:35, on the
video; Reset back to the idle card. PostHog has `timer_started` / `timer_stopped` from the new host.
Observability not read (`wrangler tail` misses a cold open's calls; PostHog stands in).
2026-12-10 on 17fcae8 (dev 7bf75fb8): pass. Cold open: the panel in 6 s, no notice, the club's custom
set and badge on the video; GREEN at 00:34; Reset back to the idle card. Observability: `GET /`, the
main JS and CSS and 14 lazy chunks, then the session, profile and club calls; no `/vite.svg`, no
`/favicon.ico`.

### ZL-04 · auto · A second open takes the chunks from the webview's cache
Do: note the time, then ⋯ → Refresh app (or Close current app and open it again). Wait for the
panel.
Expect: the panel renders again. Observability for the zoom host in that minute shows `GET /`
(the shell is `no-store`) and none of the `/zoom/assets/*` chunks ZL-03 fetched; only chunks of a
part not opened before may appear. Before this change the chunks were sent `max-age=0,
must-revalidate`, which asks the webview to revalidate each one on every open.
Evidence: Observability: `$workers.event.request.url` grouped, zoom host, each minute's window.
2026-12-10 on 17fcae8 (dev 7bf75fb8): pass. After ⋯ → Refresh app: `GET /` and six chunks, all of
the REPORT tab and never loaded before on this build (a stray click opened REPORT); none of the 16
cold-open chunks was asked for again, so none was revalidated. With REPORT open right after the
reload the video showed the Classic idle card until LIVE was opened, which is the LIVE tab's doing,
not this spec's.
2026-12-17 on d9df4e7 (dev f96b9c69; test-runs/2026-12-17-release-check-268): ZL-01 and ZL-02 (curl) pass. ZL-03 passes: a cold open, GREEN at 00:37, then Reset. ZL-04 is not settled: after Refresh app the Worker tail shows GET / and no chunk, but the tail showed no chunk requests on the cold open either, and Observability was not read.

## Not covered
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): `wrangler.jsonc` changes in a comment only (the ANNOUNCE_POSTAL_ADDRESS secret). Routing, headers and assets are untouched; no step changes.
- Reviewed against the Home URL cutover (`chore/zoom-home-url-cutover`, 2026-12-12, #81):
  production `WEB_ORIGIN` becomes `https://www.toastmusters.com` and `ZOOM_APP_HOME_URL`
  `https://zoom.timer.toastmusters.com`, the values Zoom's approval makes live. Dev's vars do not
  change, so ZL-01 to ZL-04 on dev read as before. What moves is production: the app loads from
  `zoom.timer.toastmusters.com`, and the shell's install link names
  `https://www.toastmusters.com/oauth/redirect`. That cannot run before Zoom approves the Home URL,
  so the spec is `stale` until ZL-01 (on `https://zoom.timer.toastmusters.com/`, plus the
  `zoom-install-url` meta) and ZL-03 run against production on the day the cutover is released.
  `worker/production-hosts.test.js` stands in for the values until then.
- Reviewed against the Pro launch promotion (`feat/pro-launch-promotion`, 2026-12-16):
  `wrangler.jsonc` adds one var, `CHECKOUT_PROMOTION_CODE`, empty in both environments, read
  only by Checkout (`worker/billing.js`). `worker/index.js` gains one API path,
  `/api/promotion`, placed beside `/api/me`, for the static Pro page. How the app loads is
  untouched (host, routing, headers, the shell and its chunks); no step moves.
  `worker/billing.test.js` and `worker/promotion.test.js` cover the new parts.
  Reviewed again 2026-12-17: the var now holds the launch offer's Stripe promotion code id,
  test mode on dev (active) and live on prod (archived until launch day). Still read only by
  Checkout; how the app loads is untouched and no step moves.
- Reviewed against `chore/dev-entitlement-open` (2026-12-10): `wrangler.jsonc` sets dev's
  `ENTITLEMENT_ENFORCE` back to "0", so the dev Worker treats every account as entitled. How the
  app loads is untouched (host, routing, headers, assets); no step moves.
- Reviewed against `fix/video-byte-ranges` (2026-12-11): `routeAssets` asks the asset store
  without `Range` and answers a range itself, for `video/*` files only (`worker/byte-range.js`).
  The shell and the hashed chunks are not videos and come back as before
  (`worker/routing.test.js`, "asset requests" and "video byte ranges"); the Zoom app shows no
  video (`/zoom/use-app-demo.mp4` plays on the web OAuth landing page). No step moves; Chromium
  seeking stands in `e2e/web.video-seek.spec.js`.
- Reviewed against #241 (2026-12-12): `wrangler.jsonc` changes comments only. The `AI` binding
  and `AGENDA_AI_LIMITER` now also serve Bulk edit roles' reads (`worker/roles-import.js`,
  through `worker/ai-read.js`), and the OpenRouter key, vars and daily count are shared; no
  binding, var, route or limit changed. `worker/index.js` gains one API path,
  `/api/roles/import`, placed as `/api/agenda/import` is. How the app loads is untouched (host,
  routing, headers, the shell and its chunks); no step moves. The new path is
  `worker/roles-import.test.js`'s, and its run from the `zoom.` host is
  [roles-bulk-edit](roles-bulk-edit.md) RB-06 to RB-09.
- Reviewed against `feat/announcement-email` (2026-12-16): `wrangler.jsonc` changes comments
  only, naming the new `UNSUBSCRIBE_SIGNING_KEY` secret; no binding, var or route changed.
  `worker/index.js` gains `/unsubscribe`, a Worker-rendered page placed ahead of the redirects
  like the API routes, on every host. How the app loads is untouched (host, routing, headers,
  the shell and its chunks); no step moves. The page is `worker/routing.test.js` ("/unsubscribe"),
  `worker/unsubscribe.test.js` and `e2e/web.unsubscribe.spec.js`. Not rerun. Later in the
  same branch (2026-12-17) the route also hands the Worker's `ctx` to the page, so a new
  opt-out's `email_unsubscribed` PostHog event is sent in the background; routing, hosts and
  headers are unchanged. `worker/unsubscribe.test.js` ("the email_unsubscribed event") stands
  in. Not rerun.
- Reviewed against the Pro launch analytics (`feat/pro-launch-analytics`, 2026-12-16):
  `wrangler.jsonc` changes one comment only (what `POSTHOG_API_KEY` is used for: the Stripe
  webhook's subscription events and the `plan` person property). No binding, var, route or
  header changed; `worker/index.js` passes `ctx` to the Stripe webhook and nothing else. How the
  app loads is untouched; no step moves. Not rerun.
- Reviewed against `fix/magic-link-resend` (2026-12-21): `wrangler.jsonc` drops the
  `send_email` binding `EMAIL` (top level and `env.dev`), points both environments'
  `MAGIC_LINK_FROM` at `hello@updates.toastmusters.com`, and names the new `RESEND_API_KEY`
  secret. All of it serves the club admin link only (`worker/club-magic.js`, web console). No
  route, host, header or asset binding changed; how the app loads is untouched and no step
  moves. `worker/club-magic.test.js` and `worker/flags.test.js` ("gated endpoints") stand in.
  Not rerun.
- Reviewed against `feat/296-campaign-safety` (2026-12-22): `wrangler.jsonc` changes a comment
  only, naming the new `RESEND_WEBHOOK_SECRET` secret. `worker/index.js` gains
  `/api/resend/webhook`, a signed POST beside Stripe's. No binding, var, host or header changed;
  how the app loads is untouched and no step moves. `worker/routing.test.js`
  ("/api/resend/webhook") and `worker/resend-webhook.test.js` stand in. Not rerun.
- Reviewed against the Buy Me a Coffee webhook (#249, 2026-12-29): `wrangler.jsonc` changes a
  comment only, naming the new `BMC_WEBHOOK_SECRET` secret. `worker/index.js` gains
  `/api/webhooks/buymeacoffee`, a signed POST beside Resend's. No binding, var, host or header
  changed; how the app loads is untouched and no step moves. `worker/routing.test.js`
  ("/api/webhooks/buymeacoffee") and `worker/bmc-webhook.test.js` stand in. Not rerun.
- Reviewed against `seo/old-host-serves-guides` (2026-12-29): `wrangler.jsonc` changes comments
  only (which pages the old web host serves and which it moves). `worker/index.js` changes the
  website's `www.` and bare hosts only: the old simple-tech host serves its homepage and seven
  guides again under its own address (step 2c and step 5), and the dev web hosts send
  `X-Robots-Tag: noindex, nofollow`. The `zoom.` host and `/zoom` are excluded from both, so how
  the app loads is untouched and no step moves. `worker/routing.test.js` ("adds no robots header
  to the Zoom app on dev") and `worker/old-web-host.test.js` ("leaves the answer alone on the Zoom
  host") stand in. Not rerun.
- Zoom on Windows (CEF/WebView2) caching: run ZL-03/ZL-04 on machine B when one is in the run.
- The asset cache hit rate itself: Cloudflare's dashboard metric, read by hand after a deploy
  to production (Workers → toastmaster-timer → Metrics).
