---
id: web-handoff
title: Signed in on the website from the Zoom app (one-time hand-off link)
status: stale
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
    `https://www.timer-dev.simple-tech.app/account` press Sign out if it shows a Zoom account
verified_at: never
verified_on: never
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
Do: after WH-01, press Sign out on `/account` in that browser. Open Chrome's history (⌘Y), find the
`/api/auth/handoff?t=…` entry from WH-01 and open it again (or paste the URL from the Worker tail).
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
81b585ea. `status: stale` until WH-01 to WH-03 run.

## Not covered
- Added 2026-12-20 (`feat/zoom-web-handoff`). The fallbacks are Playwright's, with the SDK mocked:
  no session, web sign-in not released for the account (the mint answers 404) or a failed request
  opens the plain link as before (`e2e/zoom.web-handoff.spec.js`); an expired link's landing on
  the console and on `/account` (`e2e/web.handoff.spec.js`). The Worker's rules (bearer only,
  single use, one minute, `returnTo` kept on the web host, the apex hop, HEAD not spending, no
  token in KV keys, PostHog or logs) are `worker/auth-handoff.test.js`.
- A link that has expired after a minute without being opened in Zoom: unit-tested only (the
  real client opens it within a second or two).
- Zoom for Windows (machine B) is not a club admin of a dev club, so it has no "Manage your club";
  its `openUrl` path is the same one new-look NL-11 and NL-23 prove for other links.
