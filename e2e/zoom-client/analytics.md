---
id: analytics
title: The Zoom app's analytics reach PostHog from Zoom for Windows and Zoom for Mac
status: current
covers:
  - apps/zoom-app/src/utils/posthog.js
  - worker/analytics-relay.js
  - packages/shared/analyticsRelay.js
  - packages/shared/clickCapture.js
automated:
  - worker/analytics-relay.test.js
  - worker/routing.test.js
  - apps/zoom-app/src/utils/posthog.test.js
  - packages/shared/__tests__/exceptionScrub.test.js
  - packages/shared/__tests__/clickCapture.test.js
  - e2e/zoom.click-capture.spec.js
needs:
  - dev deployed with the PostHog key in the build (a worktree build has none unless
    `VITE_PUBLIC_POSTHOG_KEY` is passed; check `grep -l phc_ dist/zoom/assets/*.js`)
  - machine B (Zoom for Windows), its Zoom started by the agent (`b.sh zoom-start`), which
    keeps `navigator.webdriver` false
verified_at: d9df4e7
verified_on: 2026-12-17 (machine B, Zoom for Windows, and Zoom for Mac; dev f96b9c69 = d9df4e7)
---

# The Zoom app's analytics reach PostHog from Zoom for Windows and Zoom for Mac

## Purpose
Zoom for Windows answers every request an app's page makes to a host that is not on the app's
Domain Allow List with its own `403 Blocked`. Zoom for Mac does not check page requests, and no
browser does, so nothing but a real Windows client shows it. From 2026-08-07 to this fix the app
posted analytics to `e.simple-tech.app`, which is not on the list: a Windows user sent no
`$pageview` and no custom event, only an unload beacon now and then (#195). The app now sends
analytics to `/api/relay` on its own host and the Worker passes them on
(`worker/analytics-relay.js`). This spec catches the next host that slips off the page's own
origin, and a relay that stops answering.

## Steps

### AN-01 · auto · Zoom for Windows keeps the app's analytics requests on its own host
Do: on machine B, `b.sh zoom-start`, join A's meeting. A shares the dev Timer with B
(`references/machine-b.md` §6) and B opens it from the invitation.
Expect: every PostHog request of B's Timer page is under `/api/relay/` on the page's own host
and answered 200: `array/<key>/config.js`, `flags/`, `e/`. None goes to another host. None
ends in 1 to 2 ms, which is how Zoom's own `403 Blocked` looks from the page.
Evidence: `b.sh js` on `performance.getEntriesByType('resource')`, filtered on `/api/relay`
(`responseStatus` 200); `navigator.webdriver` is `false` (when it is `true`, posthog-js sends
nothing and the step proves nothing); Worker log `POST /api/relay/e/` 200 with a Windows user
agent.

### AN-02 · auto · A `$pageview` from Zoom for Windows reaches PostHog
Do: nothing more: AN-01's open sent it.
Expect: within five minutes PostHog has a `$pageview` with `$os` Windows, `ZoomApps` in
`$raw_user_agent` and `$host` the dev Zoom host. Events can show up out of order: on
2026-12-11 the `$pageview` came in after the `$set` sent with it, and a `timer_stopped` took
four minutes.
Evidence: PostHog, events of the last 30 minutes with `$os = 'Windows'` on that host, or with
the `distinct_id` from B's `localStorage` key `ph_<key>_posthog`.

### AN-03 · auto · Starting and stopping a speaker in Zoom for Windows is recorded
Do: on B, type a speaker name, START, wait 5 s, STOP. Answer each of Zoom's virtual background
dialogs with 不允许 (two clicks, the first only focuses the dialog). Snap again after typing:
the panel adds a "Save … to the agenda" row, which moves START down, and a click at the old
spot lands on a Preview colour.
Expect: `timer_started` and `timer_stopped` from the person who sent AN-02's `$pageview`, with
`$os` Windows.
Evidence: PostHog.

### AN-04 · auto · Zoom for Mac still reports the same actions
Do: on A (the Mac), open the dev Timer, type a speaker name, START, wait 5 s, STOP.
Expect: `$pageview`, `timer_started` and `timer_stopped` with `$os` Mac OS X and `ZoomApps` in
`$raw_user_agent`, sent through `/api/relay/` like B's.
Evidence: PostHog; `reqs.sh` shows `POST /api/relay/e/` 200.

### AN-05 · auto · An uncaught error in Zoom for Windows reaches PostHog as `$exception`, scrubbed
Do: on B, with the Timer open (AN-01), `b.sh js` on
`setTimeout(() => { throw new Error('AN-05 probe for "Jane Doe" at jane@example.com') })`.
Expect: B's page loads `/api/relay/static/exception-autocapture.js` (200, the page's own host)
and posts the error to `/api/relay/`. Within five minutes PostHog has an `$exception` from the
person of AN-02 with `$os` Windows whose `$exception_list[0].value` is
`AN-05 probe for "[redacted]" at [email]`: no name, no address. No new host appears.
Evidence: `b.sh js` on `performance.getEntriesByType('resource')` filtered on `/api/relay`;
PostHog, `$exception` events of the last 30 minutes with `$os = 'Windows'` on the dev host.
2026-12-17 on d9df4e7 (dev f96b9c69; test-runs/2026-12-17-release-check-268): AN-01 to AN-05 pass, AN-01 to AN-03 and AN-05 on machine B (Zoom for Windows, a guest) and AN-04 on the Mac. This was AN-05's first real run. The value arrived as `AN-05 probe for "[redacted]" at [email]`, exception-autocapture.js came from /api/relay/static/ with 200, and no new host appeared.

### AN-06 · auto · A rage click says which control it hit, and no speaker's name
Do: on A, open the dev Timer's AGENDA tab, add a speaker called `Zelda Quill` and tap the edit
button on that row. In the form, click the name field four times within a second. Delete the
speaker afterwards.
Expect: within five minutes PostHog has a `$rageclick` with `control` `agenda-form-name` and
`$autocapture` events with `control` `tab-agenda` and `agenda-edit`. `Zelda` is nowhere in the
`elements_chain` or the properties of these events. The app's own `speaker_added` does carry the
name; it is not part of this step.
Evidence: PostHog, `$rageclick` and `$autocapture` of the last 30 minutes on the dev host.

## Not covered
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): a click now carries the
  control's name (`control`) and no element text, `aria-label`, typed value or link query
  (`packages/shared/clickCapture.js`). Same events, same relay, no new host: AN-01 to AN-05 do not
  move. AN-06 is new and gets its real run with the release check; until then
  `e2e/zoom.click-capture.spec.js` stands in: it runs the real posthog-js in Chromium and WebKit and
  reads the payload. Not rerun: no SDK bridge, no new host, no load or sign-in change.
- Reviewed against the Pro launch analytics (`feat/pro-launch-analytics`, 2026-12-16):
  `apps/zoom-app/src/utils/posthog.js` turns on posthog-js exception autocapture (uncaught
  errors and unhandled rejections, not console errors) with `before_send` scrubbing names,
  emails and URL query strings out of an `$exception` (`packages/shared/exceptionScrub.js`).
  The SDK fetches its exception code from `api_host`'s `/static/`, which is the relay, so the
  page's requests stay on its own host and AN-01 still holds. No step moves; AN-05 is new and
  gets its real run with the release check. `apps/zoom-app/src/utils/posthog.test.js`
  ("exception autocapture") and `packages/shared/__tests__/exceptionScrub.test.js` stand in
  until then. Not rerun: no SDK bridge, no new host, no load or sign-in change.
- Analytics blocked or down. Proven before the fix, when Zoom blocked every analytics request
  on Windows: the production Timer loaded and ran with no error on screen
  (test-runs/2026-12-11-windows-analytics-195). `worker/analytics-relay.test.js` covers a relay
  that cannot reach PostHog (it answers 502).
- Zoom's mobile clients, the website and Table Topics, which still post to `e.simple-tech.app`.

## Last runs
- **2026-12-11, production (master af3ac4c):** all four steps passed on each machine's own
  production app at `zoom.timer.simple-tech.app` (test-runs/2026-12-11-analytics-prod-195).
  PostHog has `$pageview`, `timer_started` and `timer_stopped` from Windows (`$os` Windows)
  and from the Mac, and the Worker log shows both platforms' `/api/relay/` requests answered
  200.
- **2026-12-11, dev (b89f4a9):** all four steps passed (test-runs/2026-12-11-analytics-zoom-195): dev 95dae3bc, built from
  b89f4a9 (this branch with `origin/dev` merged); B on Zoom for Windows 7.2.5 (WebView2 133) as a
  guest of the dev app, A on Zoom for Mac 7.2.5 (90525). B's page sent every PostHog request to
  `/api/relay/` on `zoom.timer-dev.toastmusters.com` and got 200 in 68 to 270 ms; PostHog has
  B's `$pageview`, `timer_started` and `timer_stopped` with `$os` Windows, and the same three
  from A with `$os` Mac OS X. The page's other off-origin request, Cloudflare's Web Analytics
  beacon (`static.cloudflareinsights.com`), is refused by the app's own CSP on every platform,
  so it says nothing about Zoom.
