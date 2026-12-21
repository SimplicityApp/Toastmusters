---
id: announcement-banner
title: Announcement banner (currently the pre-launch notice)
status: current
covers:
  - packages/shared/announcements.js
  - packages/ui/AnnouncementBanner.jsx
  - apps/zoom-app/src/components/AnnouncementBanner.jsx
  - apps/zoom-app/src/App.jsx
automated:
  - packages/shared/__tests__/announcements.test.js
  - apps/zoom-app/src/components/AnnouncementBanner.test.jsx
  - e2e/zoom.announcement-banner.spec.js
  - e2e/zoom.promotion.spec.js
  - packages/shared/__tests__/promotion.test.js
needs:
  - dev deployed
  - FLAGS_FORCE "1" on dev (`pro` on) for AB-01; "0" (`pro` off) for AB-02 to AB-04
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel without the "Try the new look" offer, so wherever they say "1", deploy
    "1,new_look=0" ("0" already has it off)
verified_at: 5e028e6
verified_on: 2026-12-16 (Zoom for Mac, dev 5e028e6 with the debug panel; FLAGS_FORCE flipped per step with wrangler --var)
---

# Announcement banner (currently the pre-launch notice)

A one-line notice above the tabs, picked from `ANNOUNCEMENTS` in
`packages/shared/announcements.js`: the first entry that applies to the Zoom app, has not
been closed on this device, is inside its dates and passes its flag condition. Today the
list holds two entries. First the Pro launch offer, built from `PROMOTION` in
`packages/shared/promotion.js` (id `pro-launch-2026-12`): shown from 2026-12-20 to
2027-02-28 while `pro` is on, "Launch price: CA$39.99 for your first year of Pro, then
CA$59.99." (AB-06; the copy is a draft the owner may fine-tune). Then `pre-launch-2026-11`:
"Coming soon: a fresh new look for the timer, and Pro features for your club.", shown only
while `pro` is off.

Adding or changing an entry changes `announcements.js`, which this spec covers. Rerun
AB-02 to AB-04 with the new entry's text and id, so its wording is seen at the panel's
real width.

## Purpose
Catches a notice that crowds the Zoom side panel (wraps badly or pushes the tabs off screen
at the panel's real width), a close that does not survive reopening the app, and a notice
still up after its condition has ended.

## Steps

### AB-01 · auto · No pre-launch notice once Pro is released
Do: with FLAGS_FORCE "1" on dev, open the app from Apps. Run this before AB-04, whose close
also hides the notice.
Expect: no announcement banner. The tabs sit directly under Zoom's header (or under the club
renewal banner, on a club device whose Pro is ending). Once the launch offer's terms are set
and dev is inside its dates, its banner shows here instead: that is AB-06, not a failure.
Evidence: screenshot; the footer shows the Pro chip, which proves `pro` reached the app.

### AB-02 · auto · The current announcement shows above the tabs
Do: with FLAGS_FORCE "0" on dev, open the app from Apps on a device where it was never
closed (`localStorage.toastmaster_announcements_dismissed` absent or without its id).
Expect: a light-blue line between Zoom's header and the Agenda / Live / Report tabs, with a
sparkle icon, the bold lead and the text ("Coming soon: a fresh new look for the timer, and
Pro features for your club."), and an × at the right. At the panel's default width it wraps
to two lines at most, and the tabs and timer below are fully visible.
Evidence: screenshot; PostHog `announcement_shown` with `announcement_id`.

### AB-03 · auto · The banner sits alongside the timer without getting in the way
Do: start a speech on the Live tab, let it reach green, then stop and reset.
Expect: the banner stays put, nothing jumps, and every Live tab control still works.
Evidence: screenshot at green.

### AB-04 · auto · A closed announcement stays closed after reopening
Do: click the × on the banner. Close the app (Apps → Close all) and reopen it from Apps.
Expect: the banner disappears at once and is not back after reopening.
Evidence: `localStorage.toastmaster_announcements_dismissed` holds its id; PostHog
`announcement_dismissed`.
2026-12-17 on d9df4e7 (test-runs/2026-12-17-release-check-268): AB-01 passes on the Mac. AB-02 and AB-04 pass on machine B (Zoom for Windows, a guest), because the Mac had closed the notice on 12-16; PostHog has announcement_shown and announcement_dismissed for pre-launch-2026-11. AB-03 ran on B but did not reach green (B's rules are 5 minutes). AB-05 not rerun; AB-06 waits for Dec 23.

### AB-05 · auto · On the new look, no announcement strip: its own banner says it is here
Do: with FLAGS_FORCE "1,pro=0" on dev (`new_look` on, `pro` off), open the app on a device that
never closed an announcement.
Expect: no announcement strip shows: neither the retired "New look:" note nor the "Coming soon:"
notice. Today's panel's offer ("A more modern look is ready…", with Try the new look and Take the
tour, new-look NL-27) sits above the tabs instead; on a device that tried design B, its own banner
("The new look is in.", with Learn more and Revert to old look) sits above the top row; new-look
NL-20, NL-25 and NL-26 check it.
Evidence: screenshot; no `announcement_shown` in PostHog for this open.

Run 2026-12-16, Mac only (dev 5e028e6 with the debug panel, Zoom for Mac; log: test-runs/2026-12-16-pro-release-check-mac/run.md; machine B steps deferred to the PC run): AB-01 to AB-05 passed. AB-01 with '1,new_look=0'; AB-02 to AB-04 with '0' (the device's earlier dismissal was gone, so the notice showed: two lines, tabs and timer visible, `announcement_shown` `pre-launch-2026-11`; stayed put through a speech at green; × hid it at once and it stayed hidden after Close current app and reopen, `announcement_dismissed`); AB-05 with '1,pro=0' on a device whose saved choice is the new look (design B's own banner, no strip, no `announcement_shown`).

### AB-06 · auto · The launch offer, once its terms are set
Do: with dev deployed and the run inside `PROMOTION`'s dates (`packages/shared/promotion.js`:
2026-12-20 to 2027-02-28; set 2026-12-17, start moved from 12-23 on 2026-12-20). With FLAGS_FORCE "1,new_look=0" on dev, open the app from Apps on a device where
`toastmaster_announcements_dismissed` does not hold `PROMOTION.id`. Press "See the offer".
Then set FLAGS_FORCE "0" and reopen.
Expect: a light-blue line between Zoom's header and the tabs: the bold `lead`, the `text`,
then "See the offer" and an ×. Two lines at most at the panel's default width (the copy is the
owner's; if it wraps to three, say so in the run). "See the offer" opens the system browser at
toastmusters.com/pro#offer, which the site sends on to www.toastmusters.com/pro, where "How to
get Pro" shows the same offer. With "0" (`pro` off) no offer shows, and the pre-launch notice
does (AB-02).
Evidence: screenshot of the panel and of the browser tab; PostHog `announcement_shown` and
`announcement_link_opened` with `announcement_id` = `PROMOTION.id`.

## Not covered
- Reviewed against the Pro launch promotion (`feat/pro-launch-promotion`, 2026-12-16):
  `announcements.js` gains a first entry built from `PROMOTION` (`packages/shared/promotion.js`),
  for the `zoom` and `web` surfaces, gated on `pro` and on the owner's terms being set. It ships
  dark: no dates, placeholder copy. AB-01 gains a sentence for when it is live, and AB-06 is new
  (not run: it can only run once the terms are set, and a dev deploy is a production build, so
  the dev-server preview that drives the Playwright tests is not there). Its link goes through
  the same `openExternalUrl` and apex rewrite to the same host and path as [pro-help](pro-help.md)
  PH-04; only `#offer` is new. Panel UI otherwise, not the Zoom-only surface:
  `e2e/zoom.promotion.spec.js` ("the offer is announced above the tabs while pro is on", "no line
  and no announcement for the shipped offer until its terms are set", Chromium and WebKit) and
  `packages/shared/__tests__/promotion.test.js` / `announcements.test.js` ("the shipped launch
  offer") stand in. AB-02 to AB-05 do not move. Run AB-06 in the release check after the terms
  are set. The 2026-12-16 run (AB-01 to AB-05 on 5e028e6) came before this branch; it still holds
  while the offer is dark, which the same tests check.
  Reviewed again 2026-12-17: the owner set the terms (2026-12-23 to 2027-02-28, draft copy,
  id renamed `pro-launch-2026-12` before it ever showed). From 2026-12-23, with `pro` on, the
  offer takes the place above the tabs; the pre-launch notice (AB-02 to AB-04) only ever shows
  with `pro` off, so those steps do not move. AB-06 can run from 2026-12-23 on a dev deploy.
  `e2e/zoom.promotion.spec.js` ("the shipped offer: …", at a pinned date) stands in until then.
  Reviewed again 2026-12-20: the owner moved launch day to Sun 2026-12-20, so `starts` is
  2026-12-20T00:00 EST. Only the date moved; the copy, the `pro` gate and the steps do not.
  `e2e/zoom.promotion.spec.js` and `UpgradeModal.test.jsx` pin their clocks to `PROMOTION.starts`,
  so they follow it. AB-06 can run in production once `pro` is on.
- Reviewed against the POLL tab for everyone (`feat/polls-locked`, 2026-12-08): `App.jsx` always
  renders the POLL tab, locked until `polls` and Pro are the user's. The tab row gains POLL for
  everyone, and the announcement banner above it does not move; no step moves.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `App.jsx` also mounts the Pro tour (`hooks/useProTourAutoStart.js`) and answers the Pro sheet's Open buttons. The announcement banner and its place above the tabs are untouched; no step moves. [pro-help](pro-help.md) covers the new parts. Reviewed again after the review fixes: the Pro tour also counts a start from the sheet, waits for any full-panel overlay or open menu, and a refused code alerts once. Still no step moves.
- Reviewed against the tour's auto-start (2026-12-08): `App.jsx`'s today's panel starts the guided
  tour by itself only on a fresh device with an account the Worker has never seen
  (`hooks/useGuideAutoStart.js`). AB-01 to AB-05 run on the test device, which is neither, so no
  step moves; the auto-start is [guide](guide.md) GD-05 and Playwright.
- Reviewed against "today's panel by default" (2026-12-07): `new_look` on keeps today's panel with
  its "Try the new look" offer (the `new_look_try` flag is gone), and the pre-launch notice gives
  way wherever `new_look` is on, as before. AB-05 reworded; AB-01 to AB-04 run with
  "1,new_look=0" (needs updated).
- Reviewed against "Try the new look" (2026-12-07): the pre-launch notice also gives way while
  `new_look_try` is on, when today's panel offers the new look in its own banner
  (`components/OldLookBanner.jsx`, new-look NL-27). AB-01 to AB-04 run with it off (needs
  updated); no step moves. Unit: `announcements.test.js`; Playwright:
  `e2e/zoom.new-look.try.spec.js` (no "Coming soon" beside the offer).
- Reviewed against the guided tour (2026-12-07): `App.jsx` mounts a "New here?" note
  (`components/GuideWelcome.jsx`) in the same banner style under this one, on today's panel, for a
  device that has never finished a speech. AB-01 to AB-04 run on the test device, which has timed
  speeches, so no step moves; `e2e/zoom.announcement-banner.spec.js` now picks the announcement
  by its id. The note itself is [guide](guide.md) GD-01.
- Reviewed against the new-look banner (2026-12-07): `new-look-2026-11` is retired from
  `ANNOUNCEMENTS` for design B's own banner (`b/NewLookBanner.jsx`), and today's panel mounts
  `OldLookNote.jsx` beside this banner, showing only on a device that reverted from the new
  look. AB-05 rewritten; AB-01 to AB-04 run with `new_look` off and do not move. No Zoom-only
  surface changed: `packages/shared/__tests__/announcements.test.js` ("leaves design B to its own
  banner…"), `e2e/zoom.new-look.spec.js` ("the top banner says the new look is in; no
  announcement strip says it too") and `e2e/zoom.announcement-banner.spec.js` stand in.
- The website (`apps/web`): since `feat/pro-launch-promotion` it renders the `web` surface
  (`components/SiteAnnouncement.jsx`) on the landing page, the account page and the web timer's
  panel. A browser, not the Zoom client: `e2e/web.promotion.spec.js` covers it.
- An announcement's `link`, `starts` / `ends`: the launch offer is the first entry with them,
  and AB-06 runs it once its terms are set; until then unit and e2e tests cover them.
- What replaces the pre-launch notice at launch: the one-time Pro announcement, on its own
  branch (`feat/pro-launch-announcement`) with its own spec.
- Design B's panel (`new_look` on, plan 13): AB-05 covers its note. AB-01 to AB-04 describe
  today's panel; run them with `new_look` off (`FLAGS_FORCE "1,new_look=0"` or `"0"`).

Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally): AB-05 passed with "1,pro=0"; AB-01 passed with
"1,new_look=0". AB-02 and AB-03 not run: the test device closed the "Coming soon:" notice in an
earlier run, and the Zoom webview has no inspector to clear
`toastmaster_announcements_dismissed`; it stayed closed through this run's reopenings (AB-04's
point). Rerun AB-02 to AB-04 on a device that never closed it. Log: test-runs/2026-11-16-design-b-new-look-2/run.md.

Run 2026-11-19 (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed)): AB-01 passed with "1,new_look=0"; AB-05 passed in full with
"1,pro=0" (the note showed, its × closed it, and it stayed closed after Refresh app, with no
"Coming soon:" notice). AB-02 to AB-04 still not run for the same reason as 2026-11-16: the
device closed the pre-launch notice long ago and the webview has no inspector to clear
`toastmaster_announcements_dismissed` (`defaults write ZoomChat webview.context.menu true`
would give one). Log: test-runs/2026-11-19-design-b-stack-final/run.md.
- Meeting polls (#80), merged with dev in afe007d: `App.jsx`'s classic shell adds the POLL tab
  and the poll vote banner under the tabs, both behind the `polls` flag; the announcement
  banner keeps its place above the tabs. Reviewed: no step moves. See
  [meeting-polls](meeting-polls.md).
- Meeting polls review fixes (#80): `App.jsx` only gained a comment. No step moves.
- Reviewed against the settings move (`feat/zoom-origin-move`, 2026-12-15): the Zoom app's banner now puts the move's own notices ahead of `ANNOUNCEMENTS` (`settingsMoveNotices` in `utils/settingsMove.js`), shown only on the old or new Zoom host and decided by device state, not flags. On every other host, and with no move notice due, the list and the pick are as before, so no step moves. The move's notices are steps of [settings-move](settings-move.md); `AnnouncementBanner.test.jsx` ("says first, on the new address…") and `e2e/zoom.settings-move.spec.js` stand in for them here. Not rerun.
