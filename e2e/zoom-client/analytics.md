---
id: analytics
title: The Zoom app's analytics reach PostHog from Zoom for Windows and Zoom for Mac
status: stale
covers:
  - apps/zoom-app/src/utils/posthog.js
  - worker/analytics-relay.js
  - packages/shared/analyticsRelay.js
automated:
  - worker/analytics-relay.test.js
  - worker/routing.test.js
  - apps/zoom-app/src/utils/posthog.test.js
needs:
  - dev deployed with the PostHog key in the build (a worktree build has none unless
    `VITE_PUBLIC_POSTHOG_KEY` is passed; check `grep -l phc_ dist/zoom/assets/*.js`)
  - machine B (Zoom for Windows), its Zoom started by the agent (`b.sh zoom-start`), which
    keeps `navigator.webdriver` false
verified_at: never
verified_on: never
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
Expect: within a minute PostHog has a `$pageview` with `$os` Windows, `ZoomApps` in
`$raw_user_agent` and `$host` the dev Zoom host.
Evidence: PostHog, events of the last 15 minutes with `$os = 'Windows'` on that host.

### AN-03 · auto · Starting and stopping a speaker in Zoom for Windows is recorded
Do: on B, type a speaker name, START, wait 5 s, STOP. Answer each of Zoom's virtual background
dialogs with 不允许 (two clicks, the first only focuses the dialog).
Expect: `timer_started` and `timer_stopped` from the person who sent AN-02's `$pageview`, with
`$os` Windows.
Evidence: PostHog.

### AN-04 · auto · Zoom for Mac still reports the same actions
Do: on A (the Mac), open the dev Timer, type a speaker name, START, wait 5 s, STOP.
Expect: `$pageview`, `timer_started` and `timer_stopped` with `$os` Mac OS X and `ZoomApps` in
`$raw_user_agent`, sent through `/api/relay/` like B's.
Evidence: PostHog; `reqs.sh` shows `POST /api/relay/e/` 200.

## Not covered
- Analytics blocked or down. Proven before the fix, when Zoom blocked every analytics request
  on Windows: the production Timer loaded and ran with no error on screen
  (test-runs/2026-12-11-windows-analytics-195). `worker/analytics-relay.test.js` covers a relay
  that cannot reach PostHog (it answers 502).
- Production: the same steps on B's own production app (B has added it) after a release.
- Zoom's mobile clients, the website and Table Topics, which still post to `e.simple-tech.app`.

## Not verified (2026-12-11)
No step has run in the real client: the Mac was locked, and B gets the dev app only from A's
Share. Zoom also refused to load the dev hosts in B's production Timer window (`403 Blocked`),
so there was no stand-in. What did run on dev 58e3df30, in
test-runs/2026-12-11-windows-analytics-195: the relay by curl, the fixed build in a plain
browser with its events in PostHog, and, in Zoom for Windows on the production app, a
same-origin request to `/api/relay/` reaching the network.
