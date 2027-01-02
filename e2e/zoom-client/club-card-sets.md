---
id: club-card-sets
title: Club card sets (share card artwork with the club)
status: stale
covers:
  - worker/club-cards.js
  - packages/shared/clubCards.js
  - packages/shared/cardImages.js
  - packages/shared/club.js
  - apps/zoom-app/src/components/CardImagesModal.jsx
  - apps/zoom-app/src/components/CardSetsPanel.jsx
  - apps/zoom-app/src/components/LiveTab.jsx
  - apps/zoom-app/src/hooks/useLiveTimer.js
  - apps/zoom-app/src/main.jsx
automated:
  - worker/club-cards.test.js
  - packages/shared/__tests__/clubCards.test.js
  - apps/zoom-app/src/components/CardImagesModal.test.jsx
  - packages/shared/__tests__/cardImages.test.js
  - e2e/zoom.pro-gating.spec.js
needs:
  - dev deployed
  - FLAGS_FORCE "1" on dev (the club doors are behind `pro`, and since 2026-11-14 every club
    feature is too: with `pro` off the club set is not listed; see club-pro-gate)
  - a dev club with a code, made with `node scripts/club-cli.mjs create --env dev`
  - Zoom account A, an admin or editor of that club (club-member record)
  - Zoom account B, a second Zoom account that is a member of the club (since #167 a club
    belongs to accounts, not devices), signed in on a second computer or in the web app in a
    browser profile, with no cards of its own; without a second account, CC-03 and the steps
    that use B are ⏭ with the reason
  - ENTITLEMENT_ENFORCE "1" on dev for CC-08 only (ask first; revert after)
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: 905d8d1
verified_on: 2026-11-13 (Zoom 7.2.5, macOS 26.7.2, dev 3ce801a6)
---

# Club card sets (share card artwork with the club)

Phase 1 of `docs/plans/10-pro-is-the-club-plan.md`. An admin or editor publishes one of
their own custom card sets to the club; every account in the club downloads it
and shows it on real video. Unit tests prove the server checks, the switch logic and the
download. Only the real client proves that a club image pushed through the SDK bridge
looks the same as a personal one, and that the image arrives on a second machine.

## Purpose
Catches a published set that never reaches another club device, a club card that shows on
the stage but not on the virtual background, a device whose own chosen cards are silently
replaced by the club's, and a lapsed or left club whose cards keep showing.

## Steps

### CC-01 · auto · A, the publisher, adds a custom set
Do: on A in Zoom, open the timer, Card Images, upload one image each for blue and red, Add set.
Expect: "Custom 1" appears selected. The row shows **Share with my club** (A is admin or editor).
Evidence: localStorage `toastmaster_custom_card_images` lists `custom-1` with `["blue","red"]`.

### CC-02 · auto · A shares the set
Do: on A, press **Share with my club** on Custom 1.
Expect: toast "Shared with <club>. Every club device gets these cards." A's picker now also
lists "<club> cards" (e.g. "Claude Test Club cards") as the club's set at the top, not
"Custom 1". A's own selection does not change.
Evidence: `wrangler tail --env dev` shows two `PUT /api/club/cards/<hash>` → 200 and one
`PUT /api/club/cards` → 200. KV `club-cards:<clubId>` holds both hashes; `club:<clubId>.ver`
went up by 1. R2 has `club-card/<clubId>/<hash>` for each, and nothing under `club/<clubId>/`.

### CC-03 · human · B joins the club and gets the set
Do: on B (no cards of its own), signed in to Zoom as account B with the app approved, open the
app in Zoom and enter the club code (or open `/pro/<CODE>` on the web signed in as B; it then
needs no code in Zoom). Start the timer in Timer + Camera mode with video on.
Expect: within a few seconds B's picker lists the club's set, selected. The blue card on B's
video is A's blue image; green and yellow are the Classic cards (the set skips them).
Evidence: tail shows `GET /api/club/cards/<hash>` → 200 from B, once per image, with B's
session and no `x-club` header. B's localStorage has `toastmaster_club_cards`;
`toastmaster_card_source` is absent (derived).

### CC-04 · auto · The club card reaches red on real video
Do: on B, run a speech past red.
Expect: the red card on B's video is A's red image, the same framing as a personal custom
card. Switching blue → green → yellow → red stays smooth (no visible decode stall).
Evidence: screenshot of B's self-view at red.

### CC-05 · auto · A device with its own cards keeps them
Do: on a device that had picked Modern before joining, open Card Images.
Expect: Modern stays selected; the club's set is listed above it but not selected. Choosing
the club's set shows it; choosing Modern again goes back.
Evidence: `toastmaster_card_source` is `club`, then `own`.

### CC-06 · auto · Members cannot publish
Do: as account B, a club member (not editor or admin), open Card Images.
Expect: no **Share with my club** button on any custom set.
Evidence: a forced `PUT /api/club/cards` with B's session returns 403. The same request with no
session at all returns 401 before the role check (there are no guest club devices any more).

### CC-07 · human · An admin removes the set from the console
Do: on the web, open `/club/admin` as the club admin. Under Card set, press **Remove card set**.
Expect: the section says there is no card set. The next time B opens the timer, the club's set
leaves the picker and B shows its own choice (Classic on a device that never chose). Since #167
the club is re-read on every open once the session exists (no 24 h wait), so closing and
reopening the app as B is enough.
Evidence: tail shows `DELETE /api/club/cards` → 200; KV `club-cards:<clubId>` is gone and
`ver` went up by 1.

### CC-08 · human · A lapsed club stops showing its set
Do: with ENTITLEMENT_ENFORCE "1", republish a set from A, then set the club record to
`canceled` with `currentPeriodEnd` in the past. Close and reopen the app as B.
Expect: B shows its own choice (Classic) and the picker no longer lists the club's set. A's
**Share with my club** is gone. Revert the club record and ENTITLEMENT_ENFORCE afterwards.
Evidence: `GET /api/club` returns `entitled: false`; B's `toastmaster_club_cards` remains.

### CC-09 · auto · A republishes; the old image is pruned
Do: on A, add a second custom set and press **Share with my club** on it, at least 15 minutes
after the first share.
Expect: the club row at the top of A's picker shows the new set. B keeps the previous set until
it next opens the timer (see CC-07).
Evidence: `PUT /api/club/cards` → 200; KV `club-cards:<clubId>` names only the new hashes and
`ver` went up by 1; `GET /api/club/cards/<old hash>` with B's session → 404 (pruned).

### CC-10 · auto · Without Pro, the device's own set is locked and Classic reaches the video
Do: with FLAGS_FORCE "1,new_look=0" on dev, on an account with neither Pro nor a club (B as a
guest on machine B, or A after leaving the club), with a custom set "Custom 1" chosen earlier
(made while `pro` was off, or with Pro), open Card Images. Then time a speech in Timer + Camera
until green. Then give the device Pro (rejoin the club) and reopen the app.
Expect: without Pro, Custom 1 is listed greyed with a lock and Classic is selected; under "Add
your own": "Your own cards are a Pro feature. Your saved sets are kept, and come back when you
upgrade. Upgrade to Pro". Choosing Custom 1 opens the upgrade and switches nothing. The first card
the app puts on the video at load is the **Classic** blue card (a custom card waits for the plan,
`customCardSetsPending`), and the virtual background at green is the **Classic** green card, not
the custom image. My background (the
own background between speeches) still uploads and shows: it is not a card set. With Pro again,
Custom 1 is selected without picking it (after about a second of Classic at load), and its green
image reaches the video.
Evidence: screenshots of the panel and of the video at green, both times; while locked,
`toastmaster_custom_card_images` still reads `selectedSetId: "custom-1"`.

Run 2026-12-09 (feat/pro-gating 4f06587, dev with FLAGS_FORCE "1,new_look=0"; B = machine B as a guest
with a seeded custom-1): the locked panel, choosing Custom 1 (opens the upgrade, switches nothing, stored
choice kept) and Classic GREEN on B's video at green passed. Finding: the first card pushed at load, before
the plan is known, was CUSTOM BLUE; Classic followed on the next push (on a guest the follow-up push was lost
behind Zoom's permission prompt). The Pro-again half and the My background upload were not run (B cannot hold
Pro as a guest). Log: test-runs/2026-12-09-cc10-pro-card-sets/run.md.
Rerun 2026-12-09 after the hold (c9adb3c): the first card B's video got at load was the Classic blue card, and
the stored choice stayed custom-1; the finding above is fixed. Log: test-runs/2026-12-09-cc10-first-card-hold/run.md.

Run 2026-11-24 (factory/167 9d094d6, dev fd826c9b with FLAGS_FORCE "1,new_look=0", then c5175c33 with "1" for
CC-09 in the new look's Cards sheet, which has the same Share rows): CC-01, CC-02, CC-05 (on A's device) and
CC-09 passed — the republish pruned both old images (404) and the club set was then re-shared from Custom 1, so
Claude Test Club keeps its CLUB BLUE / CLUB RED set. CC-03, CC-04, CC-06, CC-07 and CC-08 need account B and
were not run. Use fresh images: re-uploading the fixtures already in the club set hashes the same. Log: test-runs/2026-11-24-167-zoom-pass-2/run.md.


Run 2026-12-16, Mac only (dev 5e028e6 with the debug panel, Zoom for Mac; log: test-runs/2026-12-16-pro-release-check-mac/run.md; machine B steps deferred to the PC run): CC-05 (the club's set and the device's own Custom 2 each reach the real video) and CC-09 (republished with the existing Custom 2 instead of uploading: toast, KV `club-cards:<club>` names only the new hash, club ver +1; then Custom 1 shared again so the club's set is CLUB BLUE/CLUB RED as before) passed. CC-01/CC-02 not redone (the account already has two sets). CC-03, CC-04, CC-06 to CC-08 and CC-10 need B or a free account: not run.


Run 2026-12-17, the machine B half (dev 5e028e6, the committed build; A = Zoom for Mac, B = Zoom for Windows, a guest of the dev app; log: test-runs/2026-12-17-pro-release-check-pc/run.md): CC-10 not run: it needs a custom card set saved on B, and B is a free guest of the dev app, where custom sets are Pro.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech applies to it
  and no longer stops the clock, in `useLiveTimer.js`. It adds a card push when the new times change the colour, the same push as at START:
  the cards are the same, each at its time. A swatch pressed right after the typing is the only card pushed;
  no step moves. timer-core TC-33 covers it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): times set by hand for the Custom role stay after a tab visit, in `useLiveTimer.js`.
  It only changes which times a Custom speech has: the cards are the same, each at its time;
  no step moves. timer-core TC-32 and new-look NL-34 cover it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `useLiveTimer.js` reads
  min:sec or seconds from the shared setting instead of a copy of its own. It only says how times are typed: which card shows, and when, is unchanged;
  no step moves. `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)") stand in. Not rerun.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): `LiveTab.jsx`'s buttons, Card images among them, get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` stands in. Not rerun.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): the count-up's − and + now move by 0.09 of the frame's height, up to 0.45 instead of 0.33. Which
  card is on the video, and when, is untouched; no step moves. timer-core TC-29 has the check.
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): `main.jsx` hands the session's `emailUpdates` to a small store beside the flags. Card sets are untouched; no step changes. `e2e/zoom.email-updates.spec.js` stands in.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `LiveTab.jsx` renders the dev-only bench panel at the top of the LIVE tab, and only in a build with `VITE_ENABLE_COLOR_BENCH=true` (never the dev server, e2e or production). No step moves. Stood in for by `ColorBenchPanel.test.jsx`.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): `main.jsx` registers the Zoom client version on events, and `useLiveTimer.js` tags RESET and the eraser for timing. Card sets, their sync and their pushes are untouched; no step moves.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): only which card a repaint draws while a new one is
  on its way. Card sets and their sync are untouched; no step moves.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): only whether the time on a Timer Only card is
  redrawn once the app is shown again. Card sets and their sync are untouched; no step moves.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): which card
  the time is drawn on after a refused eraser: the one already up. Card sets and their sync are untouched; no step moves.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): only what the
  panel says after Don't Allow or no answer to Zoom's prompt, or when there was nothing left to take off. Card sets and
  their sync are untouched; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): when a card waiting its turn goes
  up, and which mode wins when it is pressed twice. Card sets and their sync are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): a mode switch asks
  `getBackgroundUrl` for the card once the prompt is answered, so a set changed meanwhile is the one shown. Card
  sets and their sync are untouched; no step moves.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `useLiveTimer.js` now watches the club badge (the `pro` flag, the club and its logo) and, when it changes under a card already on the video, calls `repaintClubBadge` in `zoomSdk.js`, which waits for any push in flight and repaints only a stale badge: the filter frame in Timer Only, the foreground layer in Timer + Camera, never the background. A card set change still re-pushes the card as before, and that push carries the badge; no step moves. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Custom card sets made Pro (`feat/pro-list-club`, 2026-12-09) (owner: "make it a pro feature"; the own background
  stays free; a free device keeps its sets, locked). `customCardSetsLocked()` in `cardImages.js`
  locks them once `pro` is known and on and the plan is known, not Pro and not a club's;
  `activeCardSetId()` then shows Classic while the stored choice stays, and `selectCardSet` /
  `addCustomCardSet` refuse a custom set. `CardSetsPanel.jsx` lists them greyed with a lock and
  offers the upgrade; `useLiveTimer.js` re-pushes the card when the lock moves. Club devices are
  unaffected (the club has Pro), so CC-01 to CC-09 stand. CC-08's lapsed device now also shows
  Classic for its own custom sets unless the account has Pro of its own. CC-10 is new and is on
  the Zoom-only surface (what reaches the virtual background), so it owes a real run on dev;
  `e2e/zoom.pro-gating.spec.js` and `CardImagesModal.test.jsx` / `cardImages.test.js` cover the
  panel and the resolver meanwhile.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `LiveTab.jsx`'s card images button gains `data-tour="pro-cards"`, and the LIVE tab opens Card Images when the Pro sheet's "Open" asks for it. The dialog and its club sets are untouched; no step moves.
- Reviewed against the guided tour's auto-start (2026-12-08): `main.jsx` now imports
  `utils/firstOpen.js` first (it only reads which keys storage holds, about 0.0004 ms for a used
  device's keys, then writes `toastmaster_first_open_at`). `/api/zoom/session` and
  `utils/zoomIdentity.js` are unchanged: the account check is its own call,
  `POST /api/zoom/first-open`, made only on a device's first open, after the session. Nothing
  club-shaped moves; no step changes. [guide](guide.md) GD-05 runs it in the real client.
- Reviewed against the guided tour (2026-12-07): `LiveTab.jsx` only gained `data-tour` marks
  and boxes for the tour ([guide](guide.md)). Card Images opens as before; no step moves.
- Reviewed against the #167 implementation: card downloads and publishes carry the session
  (Bearer in Zoom, the cookie on the web) and wait for it, and the club comes from the account,
  as CC-03, CC-06 and CC-07 now say. No step moves.
- Reviewed against #167's verify fixes: the card-set sync now starts once the club sync after
  the session has settled (not at module load), and a copy of another club is forgotten before
  the new club's set lands. CC-03's evidence (B's downloads carry B's session) is unchanged.
- Joining, leaving and removal themselves (#167): see [club-membership](club-membership.md).
- Meeting polls (#80): `club.js` also stores the club's poll template, `club-cards.js` shares its
  publisher check with it, and `LiveTab.jsx` passes poll winners to the Stage. Reviewed
  2026-11-15: the card set flow is unchanged; see [meeting-polls](meeting-polls.md). Rerun pending.
- Sharing from the web timer: same shared module and endpoints, proven by unit tests.
- Two publishers racing: the prune grace window and the client's retry are unit-tested.
- Card sets are one per club for now (open question 2 in the plan).
- The club set while `pro` is off (`clubFeaturesOn` in `club.js`, used by `cardImages.js`,
  `clubCards.js` and `CardImagesModal.jsx`): it is not listed and the device shows its own
  cards. See [club-pro-gate](club-pro-gate.md).
- The renewal reminder's 60-day window (`clubGraceReminder` in `club.js`, PR #147). Reviewed
  2026-11-14: it changes when the amber renewal line shows, not card sets; see
  [club-renewal-reminder](club-renewal-reminder.md). Not rerun for it.
- The Live tab refusing an agenda row that needs a role (#91, `LiveTab.jsx`). Reviewed
  2026-11-13: it changes which speaker loads, not the card artwork or its push; no step here
  loads an agenda row. See [timer-core](timer-core.md) TC-13.
- The Live tab's speaker controls (#168, timer-core TC-14). Reviewed against 20fe27c:
  `LiveTab.jsx` and `useLiveTimer.js` changed only the speaker controls; no card-set step moves.
  Not rerun.
- Reviewed against #168's verify fixes (review round 1): the speaker controls keep a staged
  edit and the row let go of for a quick timing in the timer context across tab switches, and
  hide "Back to agenda" while a quick timing runs; no card-set step moves. Not rerun.
- Reviewed against #168's order fix (be25a33): speakers added during one speech now keep the order
  added (the Live tab's add controls only); no card-set step moves. Not rerun.
- RESET clearing the speaker's name in the shared timer state too (`useLiveTimer.js`,
  2026-11-21). Reviewed: a name-only update, which pushes nothing to the video; no step here
  depends on the name. See [timer-core](timer-core.md) TC-15. Not rerun for it.
- RESET also letting go of the agenda row and taking the role's current rules
  (`useLiveTimer.js`, 2026-11-25). Reviewed: state only, nothing pushed to the video; no step
  here presses RESET on an agenda row. See [timer-core](timer-core.md) TC-15. Not rerun for it.

Run 2026-11-13 (dev tip 905d8d1, dev 3ce801a6, A = Zoom desktop, B = web app in a browser
profile): CC-01…CC-05 and CC-09 passed; CC-02 now labels the set "<club> cards" (null label in
KV). CC-06 only from B, a guest with no Zoom session: 401, not the member 403. CC-07 (console
sign-in) and CC-08 (lapsing the club) not run. Log: test-runs/2026-11-13-pre-master-specs/run.md.

Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally; FLAGS_FORCE "1,new_look=0", A = Zoom desktop): CC-05
passed. CC-01 added and selected "Custom 1" but showed no **Share with my club**: A's cached
club role was null although its member row says admin. Its last refresh went out before the
Zoom session existed (`refreshClub` at module load in `main.jsx`), so the server could not
name the caller; tracked separately. CC-02 and CC-09 blocked by that; the set was deleted
again. CC-03, CC-04, CC-06 to CC-08 need B, a member device or the console and were not run;
CC-10 passed on #145's run the same day. Log: test-runs/2026-11-16-design-b-new-look-2/run.md.

Not run 2026-11-19 (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed)): the test device was no longer in Claude Test Club. The daily run
earlier that day saw GET /api/club → 401 and POST /api/club/leave at start-up (the club token
was past 24 h; `refreshClub` calls `leaveClub()` on a 401), and the app offers a personal-Pro
device no code field to rejoin. Rerun once the device is back in the club (or after #167).
Log: test-runs/2026-11-19-design-b-stack-final/run.md.
- Reviewed against the settings move (`feat/zoom-origin-move`, 2026-12-15): `main.jsx` renders through a shared `root`, holds the first paint only on a device's first open at the new Zoom address (until the settings copy is read, then reloads), and starts the copy's saving on the old address once the session answers. The card-set sync and its order after the club sync are unchanged; no step moves. [settings-move](settings-move.md) covers the new parts. Not rerun.
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. No call this spec drives changes, so no step moves. [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against `feat/card-pixels` (#266, 2026-12-22): on Windows and Mac a built-in card goes to Zoom as 640x360 pixels instead of by address in Timer + Camera, with the address as the fallback; phones and tablets keep the address (`zoomSdk.js`, `sendsCardsAsPixels`). A club's own cards already went as pixels and still do. No step moves. Not rerun; [timer-core](timer-core.md) TC-20 covers the built-in cards.
- Reviewed against #374 (`fix/374-role-picked-at-load`, 2027-01-01): `useLiveTimer.js` sets the default role before the panel
  can be used instead of a moment after it is drawn, so a role picked in that moment stays. The SDK calls that set the card, the
  count-up and the callbacks at load are the same, in the same order. Card sets are not touched, so no step moves.
  `LiveTab.firstPick.test.jsx` (both looks) stands in. Not rerun.
