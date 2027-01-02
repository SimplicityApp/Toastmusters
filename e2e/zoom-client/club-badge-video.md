---
id: club-badge-video
title: Club badge on the video, including after a reload
status: current
covers:
  - apps/zoom-app/src/hooks/useLiveTimer.js
  - apps/zoom-app/src/utils/zoomSdk.js
  - packages/shared/clubBadge.js
automated:
  - apps/zoom-app/src/hooks/useLiveTimer.test.jsx
  - apps/zoom-app/src/utils/zoomSdk.test.js
needs:
  - dev deployed
  - FLAGS_FORCE with `pro` on and `new_look` off on dev ("1,new_look=0"; the Marketplace review
    config "1,new_look=0,polls_zoom=0" is the same for these steps)
  - the test Zoom account signed in, in a meeting, camera on, and in an active club whose badge
    has a logo and "Show on cards" on (Claude Test Club)
  - Timer Only, with "Show my own background" (between speeches) off in the display menu, so
    the card stays on the video while the timer is idle
  - the device's card set chosen in Card Images (one of its own custom sets is the case that
    failed; the club's set and Classic are checked by BV-04)
verified_at: e10cd95
verified_on: 2026-12-10 (Zoom on macOS, account A in Claude Test Club; e10cd95 merged locally with fix/in-client-code-exchange 43a5543, dev 40bb195d, FLAGS_FORCE "1,new_look=0,polls_zoom=0")
---

# Club badge on the video, including after a reload

The club's badge (its name and logo in a pill) is drawn into the frame the app pushes to the
video: baked into the card in Timer Only, on the foreground layer in Timer + Camera. It is a
club feature, so it is drawn only once the `pro` flag and the club are known, and the logo
only once it has decoded. At load all three arrive after the first card is pushed.

## Purpose
Catches the badge missing from the video while the panel's preview tile shows it. On
2026-12-10 (dev, account A, Timer Only, its own set "Custom 2"), after ⋯ → Refresh app the
video showed the card without the badge and was still missing it about 25 s later
(test-runs/2026-12-10-dev-review-ready, R4c): the load-time push went out before the club was
known, and nothing repainted for the badge alone. Also catches the fix going too far: the
card flickering, or the old card shown with the badge before the new one.

## Steps

### BV-01 · auto · The badge rides the card in Timer Only
Do: Live tab, Timer Only, timer idle. Look at the video and the preview tile.
Expect: the video shows the chosen card with the club's badge, name and logo, at the same
place and size as on the preview tile.
Evidence: screenshot of the video and the panel.

### BV-02 · auto · After ⋯ → Refresh app the badge comes back, with its logo, and stays
Do: with BV-01's card on the video, ⋯ → Refresh app. Screenshot the video at 1, 2, 3, 5, 8
and 25 s after the click (`capture-timeline.sh --start <Refresh app>`).
Expect: from 3 s on, every shot shows the chosen card with the badge, logo included, as on
the preview tile; at 25 s it is still there. Before that, Classic with no badge is the
load-time hold (a custom set waits as Classic until the plan is known, about a second); what
must not appear is the chosen card without the badge after the plan is known, or a badge
with no logo that stays.
Evidence: the timeline shots; `reqs.sh` shows the reload's GET / and the session and club
calls (200).

### BV-03 · auto · The same in Timer + Camera, on the foreground layer only
Do: switch to Timer + Camera (answer Zoom's virtual-background prompt), wait for the card,
then ⋯ → Refresh app and take the same timeline.
Expect: from 3 s on the badge, logo included, is on the video over the card, and stays.
Prompts Zoom raises for the load-time push itself are expected; none is raised later for
the badge (it is repainted on the foreground layer; `zoomSdk.test.js` "repaints only the
foreground layer in camera mode" proves the background is not pushed again).
Evidence: the timeline shots.

### BV-04 · auto · The club's set and Classic come back with the badge too
Do: Card Images → pick "<club> cards", close, ⋯ → Refresh app, screenshot at 3 and 8 s. Then
Classic, the same. Put back the set BV-01 started with.
Expect: each time the chosen set with the badge and logo from 3 s on.
Evidence: screenshots.

Run 2026-12-10 (e10cd95, dev 40bb195d; test-runs/2026-12-10-badge-after-reload/run.md): BV-01 to
BV-04 pass. After ⋯ → Refresh app with Custom 2 (PRO TEST BLUE), a capture every ~100 ms showed
the frame from before the reload, Classic with no badge from 0.6 to 1.1 s (the load-time hold),
the card with a name-only badge for ~0.3 s, then badge and logo from 1.5 s on, still there at 25 s.
Timer + Camera had the same shape, about 0.5 s sooner. The club's set showed the name-only badge
at 1 s and the logo by 3 s; Classic had badge and logo at 1 s. The first attempt the same day was
blocked before any click (the Mac was in use).

Run 2026-12-22 (83a3c01, the count-up's own lane, merged locally with dev b6cf0d0, #281 and #294; dev ec56a738 with
FLAGS_FORCE "1,new_look=0"; `readout_lane` on): BV-03 passes. After ⋯ → Refresh app in Timer + Camera the badge
with its logo is on the video in every shot (1, 2, 3, 4, 6, 9 and 14 s) and Zoom raised no prompt. BV-01, BV-02
and BV-04 were not rerun. Log: test-runs/2026-12-22-pr-271-281-mac/run.md.

Run 2026-12-30 (bab41ca, the camera size read from `config()`, #346; dev 67768600 with FLAGS_FORCE "1,new_look=0"): BV-03
passes. After ⋯ → Refresh app in Timer + Camera the badge with its logo is on the video, at the same size and place, in
every shot (1, 2, 3, 5, 8 and 25 s) and Zoom raised no prompt. BV-01, BV-02 and BV-04 were not rerun. Log:
test-runs/2026-12-30-camera-size-346/run.md.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech applies to it
  and no longer stops the clock, in `useLiveTimer.js`. It adds a card push when the new times change the colour, the same push as at START:
  the badge is drawn on it as on any other. A swatch pressed right after the typing is the only card pushed;
  no step moves. timer-core TC-33 covers it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): times set by hand for the Custom role stay after a tab visit, in `useLiveTimer.js`.
  It only changes which times a Custom speech has: the badge is unchanged;
  no step moves. timer-core TC-32 and new-look NL-34 cover it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `useLiveTimer.js` reads
  min:sec or seconds from the shared setting instead of a copy of its own. It only says how times are typed: the badge is unchanged;
  no step moves. `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)") stand in. Not rerun.
- Reviewed against the camera size read from `config()` (`Shuhao/count-up-is-the-wrong-size-on-the-video-when-the`, 2026-12-30, #346): `zoomSdk.js` now
  takes the camera's size from `config()`'s reply on every load, not only from `onMyMediaChange`. The badge rides the same foreground
  layer in Timer + Camera, so it too is drawn for the right size from the first card; how it is drawn is unchanged. No step
  moves. BV-03 rerun the same day (above); [timer-core](timer-core.md) TC-31 has the check for a wrong saved size.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): the count-up's − and + now move by 0.09 of the frame's height, up to 0.45 instead of 0.33. The
  badge's own buttons, size and place are untouched; a larger count-up can sit over the badge only where the user drags it. No step
  moves. timer-core TC-29 has the check.
- Reviewed against the timer going on while Zoom covers the app (`fix/colours-while-app-covered`, 2026-12-24): colours and time now reach the
  video with Zoom's Chat over the app, each with the badge as before. Same badge and place; no step moves. timer-core TC-28
  has the check.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `zoomSdk.js` adds `addOverlayTimingListener` (the timing events also go to listeners) and `setReadoutLaneOverride` (null by default, so `readout_lane` decides as before). Only the dev-only bench panel calls them, and it exists only in a build with `VITE_ENABLE_COLOR_BENCH=true`. No SDK call changes what it is given or when; no step moves. Stood in for by `zoomSdk.test.js` ("the readout's own lane (#266)": the override and the listener) and `colorBench.test.js`.
- Reviewed against the mode-switch fix on the same branch (2026-12-22, #266): switching away from
  Timer + Camera now takes effect inside the removal's own turn, so when the user declines Zoom's
  prompt no count-up push held back behind it is left standing on the video. The badge rides the
  same layer and follows it; no step moves.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): a badge that changes under a Timer Only card is
  drawn on the card last asked for, not the one last seen up. The same card in every step here; no step moves.
  timer-core TC-26 has the check.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): after the app is shown again, a badge that
  changes during a speech is drawn on a Timer Only card at once, not with the next colour. Same badge and place; no step
  moves. timer-core TC-27 has the check.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): a Timer Only card
  Zoom left up after the eraser is drawn again each second, badge included, instead of standing still until the next
  colour. No step moves; timer-core TC-25 has the check.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): only what the
  panel says after Don't Allow or no answer to Zoom's prompt, or when there was nothing left to take off. Nothing about
  the badge changes; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): with `readout_lane` off, a
  count-up push is left out while a card is waiting its turn; the card brings the badge and the time with it. A mode
  pressed again while the prompt is open now counts. Nothing about the badge changes; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): a mode switch carries over the
  card due once the prompt is answered, not the one up at the press. It goes up through the same `applyOverlay`,
  which draws the badge as before; no step moves.
- Reviewed against the count-up's own lane (`fix/266-readout-lane`, 2026-12-19, #266): with the `readout_lane` flag on, the foreground layer the badge rides in Timer + Camera is pushed on a lane of its own, beside the card change, and a badge repaint (BV-03) goes there too. What the layer shows is unchanged. Rerun BV-03 with the flag on (dev's FLAGS_FORCE "1,new_look=0" has it); `status: stale` until then. `zoomSdk.test.js` ("the readout's own lane (#266)") covers the ordering.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): measurement only. `zoomSdk.js` times FINISH, RESET and the eraser (`card_reset_applied`), how far the count-up on the video falls behind (`readout_lag_ms_*`), where each card image came from (`image_*`), Zoom's background check and reads (`check_ms`, `bg_read_ms`, `snapshot_ms`), SDK call failures (`<call>_error`, `timeout` for the 10 s SDK limit) and the Zoom client version (`config()`'s `clientVersion`, also a session property from `main.jsx`); `TimerContext.jsx` and `useLiveTimer.js` pass which button asked. No SDK call changes what it is given, when it runs, or in what order, so nothing the client shows changes and no real run is needed. The badge rides the same pushes, unchanged; no step moves. `zoomSdk.test.js` stands in.
- The badge on the Full-Screen Timer stage: [stage-club-badge](stage-club-badge.md).
- Moving, resizing and hiding the badge from the preview: [new-look](new-look.md) NL-10
  (design B) and the unit tests in `zoomSdk.test.js` ("the club's badge").
- No badge at all while `pro` is off, and its return when `pro` is turned on:
  [club-pro-gate](club-pro-gate.md) GP-01 and GP-03.
- The ~0.3 s name-only badge before the logo: the logo's warm-up waits for the club refresh (#167),
  so it decodes after the badge first goes up. Seen in BV-02, not a failure.
- A frame skipped or doubled when the badge arrives in the same moment as a card change (the
  flags landing as the load-time hold lets go) is sub-second and cannot be told apart in
  screenshots. `useLiveTimer.test.jsx` ("asks for the badge after the card the same flags
  released, in one render") and `zoomSdk.test.js` ("leaves it to a card change asked for in
  the same breath") prove one push of the new card, carrying the badge.
- Reviewed against `fix/in-client-code-exchange` (PR 226, merged into this branch from dev on
  2026-12-10): its `zoomSdk.js` change is `requestZoomAuthorizeCode` returning Zoom's
  `redirectUri`, nothing on the video, so no step moves. The real run above already used a build
  merged with it (43a5543).
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. No call this spec drives changes, so no step moves. [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against `feat/card-pixels` (#266, 2026-12-22): on Windows and Mac a built-in card goes to Zoom as 640x360 pixels instead of by address in Timer + Camera, with the address as the fallback; phones and tablets keep the address (`zoomSdk.js`, `sendsCardsAsPixels`). The badge rides the foreground layer, which is unchanged, so no step moves. `zoomSdk.test.js` "still pushes built-in cards by fileUrl with a club active" now covers phones and tablets. Not rerun; [timer-core](timer-core.md) TC-20 covers the new way.
- Reviewed against #374 (`fix/374-role-picked-at-load`, 2027-01-01): `useLiveTimer.js` sets the default role before the panel
  can be used instead of a moment after it is drawn, so a role picked in that moment stays. The SDK calls that set the card, the
  count-up and the callbacks at load are the same, in the same order. The badge and the card go to the video as before, so no step moves.
  `LiveTab.firstPick.test.jsx` (both looks) stands in. Not rerun.
