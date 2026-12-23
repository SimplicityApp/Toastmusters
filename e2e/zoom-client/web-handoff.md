---
id: web-handoff
title: Signed in on the website from the Zoom app (one-time hand-off link)
status: current
covers:
  - apps/zoom-app/src/utils/webHandoff.js
  - apps/zoom-app/src/components/UpgradeModal.jsx
  - worker/auth-handoff.js
automated:
  - worker/auth-handoff.test.js
  - apps/zoom-app/src/utils/webHandoff.test.js
  - apps/zoom-app/src/components/UpgradeModal.test.jsx
  - apps/zoom-app/src/components/UpgradeModal.pro.test.jsx
  - e2e/zoom.web-handoff.spec.js
  - e2e/web.handoff.spec.js
  - apps/web/src/utils/signinFailure.test.js
needs:
  - dev deployed from this branch, merged with origin/dev
  - FLAGS_FORCE "1,new_look=0" (dev's default "1" also works; the steps name today's panel)
  - the test device is the admin of its dev club (Claude Test Club), so the Pro sheet shows "Manage your club"
  - the default browser (Chrome) signed out of the dev web host before each step: on
    `https://www.timer-dev.simple-tech.app/account` press Sign out if it shows a Zoom account. Check it in
    the Chrome profile Zoom opens links in, which may not be the one Claude in Chrome drives
verified_at: fff6d09
verified_on: 2026-12-22 (Zoom on macOS, account A as the admin of Claude Test Club; fff6d09 merged locally with dev b6cf0d0 and #271, #294 (0aa6053, not pushed), dev ec56a738, FLAGS_FORCE "1,new_look=0")
---

# Signed in on the website from the Zoom app

## Purpose
The system browser Zoom opens links in shares no cookie with the app's webview, so "Manage your
club" used to land on the console signed out, and a Pro user had to sign in with Zoom again to see
the club they were just looking at in Zoom. Now the app asks the Worker for a one-time link
(`POST /api/auth/handoff` with its session, `worker/auth-handoff.js`): the browser spends it once,
within a minute, gets the same web session cookie "Sign in with Zoom" sets, and lands on the page.
This catches a link Zoom does not let out (its allow list, its `marketplace.zoom.us/z/…`
redirector), a cookie set on a host the page is not on, and a link that signs in a second time.

## Steps

### WH-01 · auto · "Manage your club" opens the console signed in
Do: with Chrome signed out of the dev web host, in Zoom press Pro (footer), then "Manage your club".
Expect: within about 3 s Chrome opens the dev console at
`https://www.timer-dev.simple-tech.app/club/admin`, already signed in as the test account: the
club's roster shows, with no "Sign in with Zoom" panel and no amber notice. The address bar shows
`/club/admin` with no `t=` left in it. The Pro sheet shows no "Could not open your browser" line.
Evidence: the final URL (`osascript -e 'tell application "Google Chrome" to get URL of active tab
of front window'`); in that tab `fetch('/api/me').then(r => r.json())` answers the test account's
uid; PostHog `web_handoff_succeeded` for `zoom:<uid>` with `seconds` (time from mint to spend) and
`club_admin_opened` with `signed_in: true`. The Worker tail shows `POST /api/auth/handoff` 200 from
the Zoom host, then `GET /api/auth/handoff` 302. Never paste the `t=` value into the run log.

### WH-02 · auto · The link works once
Do: open the link from Zoom as in WH-01 and keep the `marketplace.zoom.us/z/…` address Chrome shows
for a moment (poll the active tab with `osascript`; it forwards to `/api/auth/handoff?t=…`; the Worker
tail hides the `t=` value). Press Sign out on `/account` in that browser, then open the kept address
again **within a minute of the first click**: later, the link has expired as well, and the step no
longer shows that it works only once.
Expect: Chrome lands on `/club/admin?signin=failed&reason=handoff_expired`, signed out, with the
amber notice "The sign-in link from the Zoom app has expired. Sign in with Zoom to continue." and a
"Sign in with Zoom" button that goes back to `/club/admin`. No second session: `/api/me` answers
`uid: null`.
Evidence: the final URL and page text; PostHog `web_handoff_failed` with `reason: not_found`,
`signed_in: false`.

### WH-03 · auto · "See everything in Pro" opens the Pro page signed in
Do: with Chrome signed out of the dev web host, in Zoom press Pro, then "See everything in Pro".
On the page that opens, follow "open your account" under "How to get Pro".
Expect: Chrome opens `https://www.timer-dev.simple-tech.app/pro`; the account link lands on
`/account` showing the test account signed in, not its sign-in screen.
Evidence: the final URLs; `/api/me` answers the test account's uid; PostHog `pro_page_opened` with
`signed_in: true` and `web_handoff_succeeded`.

### WH-04 · human · Production: the link goes out on the apex and lands on www
Do: after this ships to production, as a club admin in the production app press Pro → "Manage your
club" with the browser signed out of www.toastmusters.com.
Expect: Zoom lets `https://toastmusters.com/api/auth/handoff?…` out (the allow list names the
apex, not www.); the Worker moves it to `www.toastmusters.com` without spending it, spends it there
and lands on `https://www.toastmusters.com/club/admin` signed in.
Evidence: the final URL; PostHog `web_handoff_succeeded` in production. ⏭ until it is in
production: dev's web host is not under toastmusters.com, so dev never takes the apex hop.

Run blocked 2026-12-20 (17:09): this branch (b9413ca, merged with origin/dev) was deployed to dev
(1eee44af), but when Zoom started the Mac was in use, so no step ran; dev was rolled back to
81b585ea.
Run 2026-12-22 (fff6d09 merged locally with dev b6cf0d0, #271 and #294; dev ec56a738; Zoom on macOS): WH-01 to
WH-03 pass. WH-01: `/club/admin` 0.8 s after the click, signed in, the roster showing, no `t=` in the
address. WH-02: the link opened again 10 s after the click, signed out, landed on
`/club/admin?signin=failed&reason=handoff_expired` with the notice and its button; the Worker logged
`not_found`, signed out. WH-03: `/pro` in 0.9 s, and "open your account" showed the account signed in.
WH-04 ⏭ until this is in production. Log: test-runs/2026-12-22-pr-271-281-mac/run.md.
Same day on Zoom for Windows (machine B, a build of all the open PRs together, a temporary Pro grant): WH-03
passes, and the spent link again answered a 302 to `/pro?signin=failed&reason=handoff_expired` with no cookie.

## Not covered
- Added 2026-12-20 (`feat/zoom-web-handoff`). The fallbacks are Playwright's, with the SDK mocked:
  no session, a Worker without the route (the mint answers 404) or a failed request opens the plain
  link as before (`e2e/zoom.web-handoff.spec.js`); an expired link's landing on
  the console and on `/account` (`e2e/web.handoff.spec.js`). The Worker's rules (bearer only,
  single use, one minute, `returnTo` kept on the web host, the apex hop, HEAD not spending, no
  token in KV keys, PostHog or logs) are `worker/auth-handoff.test.js`.
- A link that has expired after a minute without being opened in Zoom: unit-tested only (the
  real client opens it within a second or two).
- Zoom for Windows (machine B) is not a club admin of a dev club, so it has no "Manage your club"
  (WH-01, WH-02); WH-03 passed there on 2026-12-22 (above).
