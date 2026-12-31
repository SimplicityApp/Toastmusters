---
id: connection-notice
title: Guest-mode notice when Zoom has not approved the app, at open and mid-session (#85)
status: current
covers:
  - apps/zoom-app/src/components/ZoomConnectionNotice.jsx
  - apps/zoom-app/src/utils/zoomConnection.js
  - apps/zoom-app/src/utils/zoomSdk.js
automated:
  - apps/zoom-app/src/components/ZoomConnectionNotice.test.jsx
  - apps/zoom-app/src/utils/zoomSdk.test.js
needs:
  - dev deployed
  - a second Zoom account in the `authenticated` state, in a meeting with the owner (docs/ZOOM_AUTH_AND_REDIRECTS.md, "Reaching the authenticated state deliberately"). Machine B has added the dev app (since 2026-12-17), so first remove it from B: Zoom → 更多 → 市场 → My library → Toastmasters Timer (Development) → ⋯ → Remove. That deletes B's dev data; ask the owner first. CN-02 approves it again
  - camera on, Timer + Camera mode
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: 03d69c7
verified_on: 2026-12-21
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
Run 2026-12-21 on 03d69c7 merged with dev (dev 63c7d607; machine B a guest again after the dev app
was removed from B): B opened A's share, and its invitation now carried Zoom's guest-mode note.
Zoom asked B to allow the background change. The banner and the modal show, and
`getUserContext()` answers `authenticated`. PostHog: `zoom_connection_degraded` with
`connection_state: unauthorized`, `detected: on_open`, `returning_user: true`.
Log: test-runs/2026-12-21-247-reauth-funnel/run.md.

### CN-02 · human · Approve in the client clears it
Do: click **Approve in Zoom**, then approve in Zoom's own prompt.
Expect: Zoom's prompt opens inside the client (no browser tab); after approving, the banner
goes and the "Approved" toast shows. A new speech changes colour with no "Allow" dialog.
On Zoom for Windows the prompt is a small toast at the bottom of the Apps panel
("向Zoom账户添加以获得更加丰富的体验", with 添加 and ×). 添加 turns the panel into Zoom's
consent page ("You are about to add Toastmasters Timer", Allow / Decline). If CN-05 shrank
the toast to an (i) button, a new click on Approve in Zoom does not bring it back: click the
(i) button.
Evidence: debug log `Asked Zoom to prompt the user to add the app`, then `User context changed;
Zoom now reports the user as authorized`. PostHog, in order: `zoom_reauthorize_clicked`;
`zoom_authorize_prompted` with `attempt: 1` and `context_listener: true` (false means the page
cannot hear the approval: record it, it would explain #247); `zoom_reauthorized` with
`after_prompt: true`, `seconds_since_prompt` about as long as the approval took, and
`after_abandoned: false`. No `zoom_reconnect_clicked`.
Run 2026-12-21 on 03d69c7 (Zoom for Windows 7.2.5, machine B, after CN-05 and a Refresh app
for a fresh notice): passes. The owner asked for the approval to be done for them. The console
logged `Asked Zoom to prompt the user to add the app` 0.3 s after the click. 添加 opened the
consent page and Allow was clicked with the shared-access box left unticked. 42 s after the
prompt the console logged `User context changed; Zoom now reports the user as authorized` and
the banner went. The 5-second toast had gone before the screenshot. The green preview then
reached B's video with no Allow dialog. PostHog: `zoom_reauthorize_clicked`,
`zoom_authorize_prompted` {`attempt: 1`, `context_listener: true`}, then `zoom_reauthorized`
{`after_prompt: true`, `seconds_since_prompt: 42`, `after_abandoned: false`}. There was no
`zoom_reconnect_clicked`. The macOS half was not run (see Not covered).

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
Run 2026-12-21 on 03d69c7, Zoom for Windows 7.2.5 (machine B): passes.
- **The prompt.** The console logged `Asked Zoom to prompt the user to add the app` 70 ms after
  the click. The modal closed and the banner stayed. Zoom showed no dialog and no browser tab,
  only the 审核权限 toast at the bottom of the Apps panel ("向Zoom账户添加以获得更加丰富的体验",
  with 添加 and ×). It is easy to miss.
- **Closing it.** × does not close the toast. It shrinks it to a small (i) button over the
  panel's bottom-right corner, which stays even after Refresh app.
- **The events.** PostHog has `zoom_authorize_prompted` {`attempt: 1`, `context_listener: true`},
  then one `zoom_reauthorize_abandoned` {`prompts: 1`, `context_listener: true`} 1:59 later. It
  reached PostHog about 3 minutes after it was sent.
- **Not run.** The second-click variant was not run; `ZoomConnectionNotice.test.jsx` stands in
  for it. The macOS half was not run either (see Not covered).

Reviewed 2026-12-20 against #247 (`feat/247-reauth-funnel-events`): `promptZoomAuthorize` now
returns `{prompted, listening}` or `{prompted: false, reason, errorCode?}` instead of a boolean,
and the notice sends `zoom_authorize_prompted`, `zoom_reauthorize_abandoned` (2 minutes after
the latest prompt, at most once per wait) and the fallback's `reason` and `error_code`;
`zoom_reauthorized` gains `after_prompt`, `seconds_since_prompt` and `after_abandoned`. No copy,
flow or URL changes. CN-02's Evidence and the new CN-05 hold the real-client half;
`ZoomConnectionNotice.test.jsx` ("the approval funnel, between the click and the approval") and
`zoomSdk.test.js` ("guest mode: re-approving the app from inside Zoom") stand in for the logic.

## Not covered
- Reviewed against the camera size read from `config()` (`Shuhao/count-up-is-the-wrong-size-on-the-video-when-the`, 2026-12-30, #346): in `zoomSdk.js` only what
  is done with the camera size in `config()`'s reply changes, also when it is called again after an approval. `promptZoomAuthorize`,
  the user context and the notice are untouched; no step moves.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): in `zoomSdk.js` only the
  count-up's step and largest size change. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- Reviewed against the colour benchmark (#294, merged to dev 2026-12-22, #266): `zoomSdk.js` adds `addOverlayTimingListener` and `setReadoutLaneOverride`, used only by a dev-only bench panel. `promptZoomAuthorize`, the user context and the notice are untouched; no step changes. `zoomSdk.test.js` stands in.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): in `zoomSdk.js` only the redraw of a card already
  up changes. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): in `zoomSdk.js` only what
  `handleAppVisibilityChange` keeps about the card changes. `promptZoomAuthorize`, the user context and the notice are
  untouched; no step moves.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): in `zoomSdk.js` only
  the eraser and RESET change. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): in `zoomSdk.js` only
  taking our own card, count-up or background off reads Zoom's error codes differently. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): in `zoomSdk.js` only
  `setOverlayMode`, `clearPipelinesQueued` and `pushReadoutLayer` change. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): in `zoomSdk.js` only
  `setOverlayMode` changes. `promptZoomAuthorize`, the user context and the notice are untouched; no step moves.
- CN-02 and CN-05 on Zoom for macOS: the Mac's account A is the developer account and holds the
  dev app. A guest on the Mac would need the app removed from A, which deletes A's dev data.
  Production data stands in for now: every Mac click since 2026-11-15 was taken by Zoom (#247).
- CN-03 and CN-04 (grant dropped mid-session) have never run.
- A client that refuses `promptAuthorize` (the button falls back to the OAuth URL in the
  browser, logs `promptAuthorize not granted` and sends `zoom_reconnect_clicked` with
  `reason: not_supported`): needs an older client, or Zoom for Android, where every production
  click so far fell back (#247). The `prompt_failed` reason needs a client that takes the call
  and rejects it; `zoomSdk.test.js` covers both.
- Web sign-in's `scope_not_granted` outcome: website only, covered by `worker/auth.test.js`
  and `SignInFailureActions.test.jsx`.
