---
id: club-badge-video
title: Club badge on the video, including after a reload
status: stale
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
verified_at: never
verified_on: never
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

## Not covered
- Not run yet. 2026-12-10: the run on `fix/badge-after-reload` e10cd95 (dev 40bb195d) was blocked before
  the first click because the Mac was in use (test-runs/2026-12-10-badge-after-reload/run.md), so
  `status: stale`. Until it runs, the unit tests under `automated:` are the only proof.
- The badge on the Full-Screen Timer stage: [stage-club-badge](stage-club-badge.md).
- Moving, resizing and hiding the badge from the preview: [new-look](new-look.md) NL-10
  (design B) and the unit tests in `zoomSdk.test.js` ("the club's badge").
- No badge at all while `pro` is off, and its return when `pro` is turned on:
  [club-pro-gate](club-pro-gate.md) GP-01 and GP-03.
- A frame skipped or doubled when the badge arrives in the same moment as a card change (the
  flags landing as the load-time hold lets go) is sub-second and cannot be told apart in
  screenshots. `useLiveTimer.test.jsx` ("asks for the badge after the card the same flags
  released, in one render") and `zoomSdk.test.js` ("leaves it to a card change asked for in
  the same breath") prove one push of the new card, carrying the badge.
