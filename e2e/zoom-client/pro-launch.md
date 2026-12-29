---
id: pro-launch
title: Pro launch announcement
status: current
covers:
  - apps/zoom-app/src/components/ProLaunchModal.jsx
  - apps/zoom-app/src/components/UpgradeModal.jsx
  - apps/zoom-app/src/components/PeriodicPrompts.jsx
  - apps/zoom-app/src/components/Footer.jsx
  - packages/shared/promptScheduler.js
automated:
  - e2e/zoom.pro-launch.spec.js
  - apps/zoom-app/src/components/PeriodicPrompts.test.jsx
  - apps/zoom-app/src/components/Footer.test.jsx
  - e2e/zoom.new-look.spec.js
  - packages/shared/__tests__/promptScheduler.test.js
  - e2e/zoom.promotion.spec.js
needs:
  - dev deployed with `VITE_ENABLE_DEBUG_PANEL=true` (PL-02, PL-03 use the debug panel's prompt controls)
  - FLAGS_FORCE "1" on dev (the announcement is behind `pro`)
  - camera on, in a meeting
  - PL-04 only, a Zoom account on the Free plan with no club on the device
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: 5e028e6
verified_on: 2026-12-17 (dev 5e028e6: PL-01's Pro half, PL-02, PL-03, PL-06 in Zoom for Mac on 2026-12-16 with the debug panel; PL-01's free half, PL-04, PL-05 on machine B, Zoom for Windows, on 2026-12-17)
---

# Pro launch announcement

## Purpose
Once the `pro` flag is on, a free device gets a one-time "New: Pro for your club" window
after a speech ends, and the footer's Upgrade button carries a red dot until the user has
looked at Pro. Playwright proves the gates and the once-only rule with the SDK mocked. Only
the real client shows that the window fits the narrow Zoom panel, lands after FINISH rather
than over a running speech or Zoom's own background prompts, and hands off to the real
Upgrade dialog in Zoom's webview.

## Steps

### PL-01 · auto · Footer dot in the Zoom panel
Do: open the app on a device that is not Pro, with the `pro` flag on.
Expect: the footer's three columns read "Feedback", "Upgrade to Pro" and "Buy me a coffee"
(#160), each label in full on one line, and the sparkle icon on Upgrade to Pro carries a small
red dot. On a Pro device the middle column reads "Pro" with no dot.
Evidence: screenshot of the footer; for a Pro device, which plan the panel shows.

### PL-02 · auto · The window in the Zoom panel, and the hand-off to Upgrade
Do: debug panel → Periodic Prompts → "Pro launch" → Show. Then "See what's in Pro", and close
the Upgrade dialog.
Expect: the window "New: Pro for your club" fits the panel with no horizontal scroll: three
bullet lines, four with "A chime when the card changes, and music during breaks" while the
`sounds` flag is on (it is, under FLAGS_FORCE "1"), "The timer itself stays free. Not the one who decides? Tell your club officers.",
and the buttons "Not now" and "See what's in Pro". "See what's in Pro" replaces it with the
Upgrade dialog (its benefit list starts "Your club's brand kit on every timer card and report"
on a free device; a Pro device sees its own plan). After closing, the debug panel reads
"Pro launch: 0/1 asks, answered" (a forced show records no ask) and the footer dot is gone.
Evidence: screenshots; PostHog from this device: `pro_launch_learn_more`, then
`upgrade_prompt_shown` with `source: "pro_launch"`.
2026-12-17 on d9df4e7 (test-runs/2026-12-17-release-check-268): passes on the Mac after #259 changed UpgradeModal.jsx. The Pro device's Upgrade dialog shows its own plan and no offer line before Dec 23; PostHog has pro_launch_learn_more, then upgrade_prompt_shown with source pro_launch.

### PL-03 · auto · A Pro device is not told about Pro
Do: signed in with an account that is Pro (in a club, or a subscription), debug panel → Reset history, then
time one short speech and press FINISH. Wait 5 s.
Expect: no announcement. The debug panel reads "Pro launch: 0/1 asks". No other prompt is due
after a single speech.
Evidence: screenshot after the wait; PostHog has no `periodic_prompt_shown` with
`prompt: "pro_launch"` from this device for the run.

### PL-04 · human · A free device sees it once, after FINISH
Do: sign in to Zoom with a Free account that is in no club. With prompt history
reset (debug panel), START a speech, wait for green, FINISH. Answer Zoom's background prompt if
it shows. Wait 3 s. Close the window with "Not now". Time and finish another speech.
Expect: nothing appears while the timer runs or on the FINISH click itself; about 2.5 s after
FINISH the window appears. After "Not now" the footer dot stays. The second speech brings no
window back; the debug panel reads "Pro launch: 1/1 asks".
Evidence: screenshots; PostHog `periodic_prompt_shown` and `periodic_prompt_dismissed` with
`prompt: "pro_launch"`, once each.
Human because it needs a second, Free Zoom account signed in on the test computer.

Run 2026-11-24 (factory/167 9d094d6, dev 19f7a29c, the owner of a club): PL-01 Pro half, PL-02
and PL-03 passed; PL-01 free half, PL-04 and PL-05 not run (PL-05 needs a free
device; the second pass had none either). Log: test-runs/2026-11-24-167-club-account-invites/run.md.
Run 2026-11-13 (eeaa840, Zoom on macOS, device Pro through its own subscription): PL-02 and
PL-03 passed; PL-01 only its Pro half (no dot on "Pro"); PL-04 not run (needs a Free account).
Log: test-runs/2026-11-13-pro-launch/run.md.
Run 2026-11-28 (factory/160 c5fe7f9, dev 1a4bf9e9 with FLAGS_FORCE "1,new_look=0" and the debug panel,
club Pro device): PL-01's Pro half (Feedback, the amber "Pro" with no dot, Buy me a coffee), PL-02 (the
window fits; hand-off to the device's own plan; "Pro launch: 0/1 asks, answered"; `pro_launch_learn_more`,
`upgrade_prompt_shown` `pro_launch`), PL-03 (nothing 5.5 s after FINISH; "Pro launch: 0/1 asks · due", as
before) and PL-06 (Rate the app from the Feedback menu: the listing in a new tab, "Review ask: 0/3 asks,
answered", `review_prompt_accepted` `footer`) passed. PL-01's free half, PL-04 and PL-05 not run: no free
device. Log: test-runs/2026-11-28-160-patron-coffee-link/run.md.

### PL-05 · auto · On the new look: the dot is on the footer's Upgrade to Pro, the window is a card
Do: with FLAGS_FORCE "1" on a free device (`new_look` and `pro` on), open the app; FINISH a speech.
Expect: the red dot sits on the footer's "Upgrade to Pro" (#160: the top row has no Pro chip any
more). 2.5 s after FINISH the window shows the four timing cards over "NEW · Pro for your club"
with the same words as PL-02; "See what's in Pro" opens Upgrade as a sheet from the bottom edge.
Evidence: screenshots; `pro_launch_learn_more` in PostHog.
Not run 2026-11-16 (design B pass): the only test device is in Claude Test Club, so it has no
free plan to show the window to.

### PL-06 · auto · Rate the app from the footer's Feedback menu (#160)
Do: with FLAGS_FORCE "1,new_look=0", press the footer's Feedback, then "Rate the app". Close the
browser tab and come back to the panel.
Expect: the menu closes and the browser opens the app's Zoom Marketplace listing. The periodic
review ask is retired: `toastmaster_prompts` marks the review prompt answered. The footer still
reads Feedback, the Pro slot and Buy me a coffee.
Evidence: screenshot of the browser tab; PostHog `review_prompt_accepted` with
`source: "footer"`; `toastmaster_prompts` before and after.


Run 2026-12-16, Mac only (dev 5e028e6 with the debug panel, Zoom for Mac; log: test-runs/2026-12-16-pro-release-check-mac/run.md; machine B steps deferred to the PC run): PL-01's Pro half (Feedback · amber Pro, no dot · Buy me a coffee), PL-02 (the window fits; four bullets with sounds on; hand-off to the device's own plan; 'Pro launch: 0/1 asks, answered'; `pro_launch_learn_more`, `upgrade_prompt_shown` `pro_launch`), PL-03 (nothing 6 s after FINISH; 'Pro launch: 0/1 asks · due' as before) and PL-06 (the listing opened; 'Review ask: 0/3 asks, answered'; `review_prompt_accepted` `footer`) passed. PL-01's free half, PL-04 and PL-05 not run: the test account owns its club (same Stripe customer), so it cannot be made free on the Mac.


Run 2026-12-17, the machine B half (dev 5e028e6, the committed build; A = Zoom for Mac, B = Zoom for Windows, a guest of the dev app; log: test-runs/2026-12-17-pro-release-check-pc/run.md): PL-01's free half (B: Feedback · Upgrade to Pro with the red dot · Buy me a coffee), PL-04 (B: nothing while the timer ran; the window ~2 s after FINISH, beside Zoom's background prompt; Not now kept the dot; a second speech brought nothing back; 1 ask) and PL-05 (B on design B after Try the new look: the dot on the footer's Upgrade to Pro; the card with the four timing cards over 'NEW · Pro for your club'; See what's in Pro opened Upgrade as a bottom sheet; `pro_launch_learn_more`) passed. With the 2026-12-16 Mac run that is all six steps on 5e028e6. Two things to know for the next run: opening the Upgrade dialog (MP-01's Upgrade to Pro, say) marks the announcement answered, and a build without the debug panel enforces the 3-day gap between prompts, so PL-05 right after PL-04 needs `toastmaster_prompts` `lastPromptAt` cleared (B's DevTools, `b.sh js`).

## Not covered
- Reviewed against email on by default (#327, 2026-12-29): `Footer.jsx` loses the red dot on Feedback and its "Feedback, new" name, and opening the Feedback menu no longer marks the email switch as seen. The dot on Upgrade to Pro and the menu's items are as they were, so no step changes; the note below about a dot Feedback shares no longer applies. `apps/zoom-app/src/components/Footer.test.jsx` and `e2e/zoom.pro-launch.spec.js` stand in. Not rerun.
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): `Footer.jsx` changed in its Feedback column. The red dot on Upgrade is now drawn by a small component that Feedback's dot shares; when it shows, how it looks and the hidden "New" beside it are as they were. No step changes. `apps/zoom-app/src/components/Footer.test.jsx` (the "New" badge) and `e2e/zoom.pro-launch.spec.js` stand in.
- Reviewed against the sign-in hand-off (`feat/zoom-web-handoff`, 2026-12-20, `UpgradeModal.jsx`):
  only the two links out of the Upgrade dialog changed ([web-handoff](web-handoff.md)); the window,
  the hand-off to the dialog and the red dot are untouched, so no PL step moves. Not rerun.
- Reviewed against the Pro launch promotion (`feat/pro-launch-promotion`, 2026-12-16,
  `UpgradeModal.jsx`): while `pro` is on and the launch offer in `packages/shared/promotion.js`
  is live, one green line sits above the Monthly / Yearly buttons ("Launch price applied at
  checkout…", the owner's `checkoutLine`). It ships dark, and no SDK call is new or moved: panel
  text only. PL-02 checks the "New: Pro for your club" window's own lines and how the
  Upgrade dialog's list starts, which still hold, so no PL step moves. `e2e/zoom.promotion.spec.js`
  ("the Upgrade dialog says the launch price is applied at checkout, beside the prices", Chromium
  and WebKit) and `UpgradeModal.test.jsx` ("the launch offer beside the prices") stand in. The
  discount itself is applied by the Worker at checkout (`CHECKOUT_PROMOTION_CODE`,
  `worker/billing.test.js`); a real purchase is not stepped here.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `UpgradeModal.jsx`'s body for someone already on Pro is rewritten as "What's in your Pro" ([pro-help](pro-help.md)). The free pitch, the prices, the code field below them and the one-time announcement that leads there are unchanged, and `Footer.jsx` only gains a `data-tour` mark. No PL step moves. Reviewed again after the review fixes: the Pro tour also counts a start from the sheet, waits for any full-panel overlay or open menu, and a refused code alerts once. Still no step moves.
- Reviewed against the Pro list rework (`feat/polls-locked`, 2026-12-09, `UpgradeModal.jsx`): only the sheet for someone already on Pro changes (the club's tick list moves into "What's in your Pro"). The free pitch, the prices and the code field are unchanged. No PL step moves.
- Reviewed against the new look's questions (`feat/new-look-feedback`, 2026-12-08):
  `promptScheduler.js` adds two prompts and `PeriodicPrompts.jsx` enables them by look ("How do you
  like the new look?" on design B only, "What made you switch back?" on today's panel after a
  second switch back). The Pro announcement still comes before the club and review prompts, its
  rule and the 3-day cooldown are unchanged, and the debug panel lists the two new rows. No PL step
  moves; [new-look](new-look.md) NL-29 and NL-30 cover the new prompts. Their counts and asks are
  kept in `toastmaster_new_look_prompts` on the device, never synced, so `toastmaster_prompts`
  (which PL-02/03's debug panel reads and resets) holds exactly what it held before.
- The footer while `pro` is off: since the merge with dev (2026-11-14) it shows the locked
  "Pro (coming soon)" button instead of nothing. See [pro-coming-soon](pro-coming-soon.md).
- The purchase flow inside the Upgrade dialog (the pro-club area is not migrated to a spec yet;
  see `INDEX.md`). Joining a club with its code there is
  [club-membership](club-membership.md).
- Reviewed against #167 (club Pro by Zoom account): the footer now fetches the Upgrade dialog
  right after the first paint so the code field is there on the click, and the Review button's
  accessible name starts with its visible "Review" ("Review Toastmusters Timer on the Zoom App
  Marketplace"). Nothing a step looks at moves.
- Reviewed against #167's verify fixes: the Footer keeps the open Upgrade dialog's component
  until it closes, so `upgrade_prompt_shown` fires once per open even when the preload lands
  after the click (it fired twice). PL-02's evidence is unchanged.
- Reviewed against the #160 implementation: the Upgrade to Pro column keeps the dot and the
  preloaded dialog; Rate the app moved into the Feedback menu with the same events and the same
  "only once the listing opened" rule. PL-01, PL-05 and PL-06 already say so.
- The web timer: it has no Pro announcement. Its prompts are unchanged.
- The 28-day end of the footer dot (`PRO_LAUNCH_BADGE_DAYS`): unit-tested with a pinned clock.
- A link for club officers: there is no page about Pro on the website to point at yet.
- AI agenda import (#111, `UpgradeModal.jsx`): while `agenda_ai` is on, the Upgrade dialog's
  benefit list has one more line, "AI reads any agenda: paste it, or upload a photo or a
  file", after the sounds line. Reviewed: PL-02 checks the "New: Pro for your club" window's
  own lines and only how the Upgrade dialog's list starts, so nothing a step looks at moves.
  Under FLAGS_FORCE "1" the line is there; see [agenda-import](agenda-import.md) IM-12.
- Reviewed against #241 (2026-12-12, `UpgradeModal.jsx`): while `roles_ai` is on, the Upgrade
  dialog's benefit list has one more line, "AI turns a meeting guide or timing card into your
  roles", after the agenda's. PL-02 checks the "New: Pro for your club" window's own lines and
  only how the Upgrade dialog's list starts ("Your club's brand kit on every timer card and
  report"), which still holds, so no PL step moves. Under FLAGS_FORCE "1" the line is there.
  `UpgradeModal.test.jsx` ("lists the roles read alone while only roles_ai is on" and the three
  cases beside it) stands in; [roles-bulk-edit](roles-bulk-edit.md) RB-10 opens the dialog from
  Bulk edit roles on a free plan.
- Copy in Zoom (`fix/zoom-copy-native`): the Upgrade dialog's checkout-link Copy button now copies
  the way Ctrl+C does (`copyText`), because Zoom refuses `navigator.clipboard`; so does the club
  code's (see [club-membership](club-membership.md)). No step copies them; nothing a step looks at
  moves.
