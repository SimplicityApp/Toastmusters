---
id: connection-notice
title: Guest-mode notice when Zoom has not approved the app, at open and mid-session (#85)
status: draft
covers:
  - apps/zoom-app/src/components/ZoomConnectionNotice.jsx
  - apps/zoom-app/src/utils/zoomConnection.js
  - apps/zoom-app/src/utils/zoomSdk.js
automated:
  - apps/zoom-app/src/components/ZoomConnectionNotice.test.jsx
  - apps/zoom-app/src/utils/zoomSdk.test.js
needs:
  - dev deployed
  - a second Zoom account in the `authenticated` state, in a meeting with the owner (docs/ZOOM_AUTH_AND_REDIRECTS.md, "Reaching the authenticated state deliberately")
  - camera on, Timer + Camera mode
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: never
verified_on: never
---

# Guest-mode notice when Zoom has not approved the app, at open and mid-session (#85)

Migrated from `docs/ZOOM_TEST_PLAN.md` Steps 1c and 1e.

## Purpose
A user signed into Zoom whose grant is missing or lapsed is `authenticated`, not `authorized`:
the app still opens, but Zoom asks "Allow" on every colour change. Catches an app that never
offers the in-client fix, and (since #85) one that misses a grant dropped while the panel is
already open, or covers a running speech with the modal. Since #247 it also proves the events
between the click and the approval, so the funnel can say where users stop.

## Steps

### CN-01 · human · Notice at open
Do: as the `authenticated` account, open the app in the meeting from the App Launcher.
Expect: amber banner "Zoom asks permission on every color change until you approve this app",
and the "Approve Toastmusters Timer in Zoom" modal once per session.
Evidence: screenshot; PostHog `zoom_connection_degraded` with `connection_state: unauthorized`,
`detected: on_open`.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app, dev 67fc2856 with FLAGS_FORCE
"1,new_look=0"): the banner and the modal show on B. B opened the app from A's in-meeting Share
invitation, not the App Launcher: on dev only the developer account can add the app. PostHog not
proven: B's Timer sent no PostHog events at all (not even `$pageview`), so the event is unchecked.
Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.

### CN-02 · human · Approve in the client clears it
Do: click **Approve in Zoom**, then approve in Zoom's own prompt.
Expect: Zoom's prompt opens inside the client (no browser tab); after approving, the banner
goes and the "Approved" toast shows. A new speech changes colour with no "Allow" dialog.
Evidence: debug log `Asked Zoom to prompt the user to add the app`, then `User context changed;
Zoom now reports the user as authorized`. PostHog, in order: `zoom_reauthorize_clicked`;
`zoom_authorize_prompted` with `attempt: 1` and `context_listener: true` (false means the page
cannot hear the approval: record it, it would explain #247); `zoom_reauthorized` with
`after_prompt: true`, `seconds_since_prompt` about as long as the approval took, and
`after_abandoned: false`. No `zoom_reconnect_clicked`.

### CN-03 · human · Grant dropped mid-session raises the banner
Do: as an `authorized` user, start a speech, then drop the grant while the timer runs (remove the
app for that account in the Marketplace, or switch to the guest-mode state).
Expect: if the client fires `onMyUserContextChange`, the amber banner appears at once and no
modal covers the running timer. If nothing appears and the log has no `User context changed`
line, the client did not fire the event: record the date and client version in
`docs/ZOOM_AUTH_AND_REDIRECTS.md` (status-contract assumptions); the drop is caught at next open.
Evidence: debug log; PostHog `zoom_connection_degraded` with `detected: mid_session`.

### CN-04 · human · The modal waits for the speech to end
Do: after CN-03, click **Stop**.
Expect: the modal opens now, unless it was already closed once in this Zoom session (then only
the banner stays).
Evidence: screenshot.

### CN-05 · human · An unanswered prompt is recorded as abandoned (#247)
Do: as the `authenticated` account, click **Approve in Zoom**; when Zoom's prompt shows, close
it without approving (or leave it). Keep the panel open for 2 minutes. Do this once on Zoom for
macOS and once on Zoom for Windows.
Expect: write down what Zoom shows after the click on each client (a window, a sheet, a browser
tab, or nothing at all) and how it is closed. The banner stays. About 2 minutes after the click,
one `zoom_reauthorize_abandoned`; a second click before then restarts the 2 minutes and still
sends only one.
Evidence: debug log `Asked Zoom to prompt the user to add the app`; PostHog
`zoom_authorize_prompted` then `zoom_reauthorize_abandoned` with `prompts: 1` (2 after a second
click) and the same `context_listener`. Screenshot of what Zoom showed.

Reviewed 2026-12-20 against #247 (`feat/247-reauth-funnel-events`): `promptZoomAuthorize` now
returns `{prompted, listening}` or `{prompted: false, reason, errorCode?}` instead of a boolean,
and the notice sends `zoom_authorize_prompted`, `zoom_reauthorize_abandoned` (2 minutes after
the latest prompt, at most once per wait) and the fallback's `reason` and `error_code`;
`zoom_reauthorized` gains `after_prompt`, `seconds_since_prompt` and `after_abandoned`. No copy,
flow or URL changes. CN-02's Evidence and the new CN-05 hold the real-client half;
`ZoomConnectionNotice.test.jsx` ("the approval funnel, between the click and the approval") and
`zoomSdk.test.js` ("guest mode: re-approving the app from inside Zoom") stand in for the logic.

## Not covered
- A client that refuses `promptAuthorize` (the button falls back to the OAuth URL in the
  browser, logs `promptAuthorize not granted` and sends `zoom_reconnect_clicked` with
  `reason: not_supported`): needs an older client, or Zoom for Android, where every production
  click so far fell back (#247). The `prompt_failed` reason needs a client that takes the call
  and rejects it; `zoomSdk.test.js` covers both.
- Web sign-in's `scope_not_granted` outcome: website only, covered by `worker/auth.test.js`
  and `SignInFailureActions.test.jsx`.
