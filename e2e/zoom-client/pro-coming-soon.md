---
id: pro-coming-soon
title: Footer Pro button before the launch (locked, "Pro is coming soon")
status: current
covers:
  - apps/zoom-app/src/components/ProComingSoon.jsx
  - apps/zoom-app/src/components/Footer.jsx
automated:
  - apps/zoom-app/src/components/ProComingSoon.test.jsx
  - apps/zoom-app/src/components/Footer.test.jsx
  - e2e/zoom.pro-coming-soon.spec.js
needs:
  - dev deployed
  - FLAGS_FORCE "0" on dev (`pro` off) for PC-01 to PC-03; "1" for PC-04
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: d9df4e7
verified_on: 2026-12-17 (Zoom for Mac, d9df4e7: FLAGS_FORCE "0" for PC-01 to PC-03, the committed "1,new_look=0,polls_zoom=0" for PC-04)
---

# Footer Pro button before the launch (locked, "Pro is coming soon")

While `pro` is off, the footer keeps a Pro button in its usual place, greyed with a small
lock. Pointing at it, or clicking it, opens a short list of what Pro will bring. Once `pro`
is on, it is the real Pro / Upgrade button again.

## Purpose
Catches a footer whose labels no longer fit on one line in the 360-400px panel, a list that opens off
screen or under other content in the Zoom webview, a hover that never closes, and a locked
button that survives the launch.

## Steps

### PC-01 · auto · A locked Pro button sits in the footer while `pro` is off
Do: with FLAGS_FORCE "0" on dev, open the app from Apps and look at the footer, at Zoom's default
width and with the panel dragged narrower (about 360 px).
Expect: three equal columns, each an icon above its label, left to right: "Feedback", a grey
"Pro coming soon" with a lock in place of the sparkle, and "Buy me a coffee" (#160). Every label
in full on one line at both widths; no horizontal scrollbar. No "Upgrade" anywhere in the footer.
Evidence: screenshot of the footer at each width.

### PC-02 · auto · Pointing at it lists what is coming
Do: point at the locked Pro button, then move the pointer away.
Expect: a white card opens above the button, inside the panel: "Pro is coming soon", then
three ticked lines (sounds; club card sets on every club timer; voting for Best Table
Topics and Best Evaluator), "And more: your club's logo, shared timings, meeting history."
and "The timer itself stays free." It closes when the pointer leaves.
Evidence: screenshot with the card open; PostHog `pro_coming_soon_opened` with
`trigger: "hover"`.

### PC-03 · auto · A click keeps the list open
Do: click the locked Pro button, move the pointer away, then click on the Live tab's
"Timing Role" label.
Expect: the card stays open after the pointer leaves, and closes on the click elsewhere.
Nothing else happens on that click.
Evidence: screenshots; PostHog `pro_coming_soon_opened` with `trigger: "click"`.

### PC-04 · auto · The real Pro button is back once `pro` is on
Do: set FLAGS_FORCE "1" on dev and reopen the app.
Expect: no lock. The middle column of the footer: a Pro device shows the amber "Pro"; a free
device shows "Upgrade to Pro" in full, with a small red dot on it until the Pro announcement has
been looked at (see [pro-launch](pro-launch.md); reviewed 2026-11-14 when #144 merged dev, not
rerun for it). Feedback stays on its left and Buy me a coffee on its right.
Evidence: screenshot of the footer.
2026-12-17 on d9df4e7 (test-runs/2026-12-17-release-check-268): in Zoom for Mac, PC-01 to PC-03 pass with FLAGS_FORCE "0", and PC-04 passes after the restore to "1,new_look=0,polls_zoom=0".

## Not covered
- Reviewed against email on by default (#327, 2026-12-29): `Footer.jsx` loses the red dot on Feedback and its "Feedback, new" name, and opening the Feedback menu no longer marks the email switch as seen. The Pro slot, locked or not, is untouched, so no step changes. `apps/zoom-app/src/components/Footer.test.jsx` and `e2e/zoom.pro-coming-soon.spec.js` stand in. Not rerun.
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): `Footer.jsx`'s Feedback column gains the email switch in its menu and a dot (read out as "Feedback, new"), only where the Worker offers it. The Pro slot is untouched; no step changes. `apps/zoom-app/src/components/Footer.test.jsx` stands in.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `Footer.jsx`'s Pro button gains `data-tour="pro-footer"`, where the Pro tour ends. Before the release the slot is still "Pro coming soon", locked; no step moves.
- The web app, whose header has no Pro button of this kind.
- Touch: the Zoom desktop client is mouse-driven, and a click works the same as a tap.
- Reviewed against #167: `Footer.jsx` now fetches the Upgrade dialog right after the first
  paint, and the Review button's accessible name is "Review Toastmusters Timer on the Zoom App
  Marketplace" (its visible "Review" is unchanged). No step here moves.
- Reviewed against #167's verify fixes: the Footer keeps the open Upgrade dialog's component
  until it closes, so the preload landing later no longer remounts it. Nothing here moves.
- Reviewed against the #160 implementation: the locked button is the footer's middle column,
  its accessible name now its visible "Pro coming soon", and its card opens above it centred on the
  column so it stays inside a 360 px panel. PC-01 and PC-04 already say so; PC-02 and PC-03 do not
  move.

Run 2026-11-19 (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed)): PC-01, PC-02 and PC-03 passed with FLAGS_FORCE "0"; PC-04 passed
with "1,new_look=0" on a Pro device (amber "Pro"; the device is personal Pro since it dropped
out of its club). The free-device half of PC-04 (Upgrade with the dot) not run: no free device.
Log: test-runs/2026-11-19-design-b-stack-final/run.md.

Run 2026-11-28 (factory/160 c5fe7f9, the three-column footer): PC-01, PC-02 and PC-03 passed with
FLAGS_FORCE "0" (dev ee876d2d): Feedback, a grey "Pro coming soon" with a lock and Buy me a coffee,
one line each at the panel's ~362 pt; the card opens above the middle column, inside the panel;
PostHog `pro_coming_soon_opened` with `hover`, then `click`. PC-04 passed with "1,new_look=0" (1a4bf9e9)
on the club Pro device: the amber "Pro" between Feedback and Buy me a coffee. The free-device half of
PC-04 not run: no free device. Log: test-runs/2026-11-28-160-patron-coffee-link/run.md.
