---
id: guide
title: The guided tour, in both looks
status: draft
covers:
  - apps/zoom-app/src/components/GuideTour.jsx
  - apps/zoom-app/src/components/GuideWelcome.jsx
  - apps/zoom-app/src/components/guideSteps.js
  - apps/zoom-app/src/components/OverlayModeMenu.jsx
  - apps/zoom-app/src/hooks/useGuideAutoStart.js
  - apps/zoom-app/src/utils/firstOpen.js
  - worker/seen.js
  - scripts/seed-seen-accounts.mjs
automated:
  - e2e/zoom.guide.spec.js
  - e2e/zoom.new-look.banner.spec.js
  - apps/zoom-app/src/components/GuideTour.test.jsx
  - apps/zoom-app/src/components/GuideWelcome.test.jsx
  - apps/zoom-app/src/components/OverlayModeMenu.test.jsx
  - apps/zoom-app/src/App.guide.test.jsx
  - apps/zoom-app/src/utils/firstOpen.test.js
  - worker/seen.test.js
  - worker/routing.test.js
  - apps/zoom-app/src/b/TopBar.test.jsx
  - apps/zoom-app/src/b/NewLookShell.test.jsx
needs:
  - dev deployed
  - for GD-01 to GD-03, FLAGS_FORCE "1,new_look=0,pro=0" (today's panel, no "Try the new look" offer, which takes the "New here?" note's place), restored after
  - for GD-05, the test account's `seen:zoom:<uid>` present in dev's PROFILES (seeded with `scripts/seed-seen-accounts.mjs --env dev`, or written by an earlier session)
  - for GD-04, FLAGS_FORCE "1,pro=0" and the device on design B ("Try the new look" first: it is opt-in until January 30)
  - for GD-01, a device that has never finished a speech: save `localStorage.toastmaster_prompts`, then remove it and `toastmaster_guide_welcome_closed`; put `toastmaster_prompts` back before GD-03
verified_at: never
verified_on: never
---

# The guided tour, in both looks

## Purpose
The panel shows someone around: the tour dims it, circles one part at a time and says what each
is. On today's panel it is offered once to someone new ("New here?", a device that has never
finished a speech) and is in the display menu any time; on design B the new-look banner's Learn
more starts it (new-look NL-25) and ⋯ has it any time. This catches a tour that circles the wrong
thing or nothing, a card that covers what it explains or leaves the panel, a click that gets
through the dim to START, the "New here?" note showing to someone who has timed speeches or
coming back once closed, and either menu losing its way back to the tour.

## Steps

### GD-01 · auto · Someone new is offered the tour on today's panel
Do: with the needs above (today's panel, no finished speeches on the device), Refresh app.
Expect: "New here? A one-minute tour shows you around. Take the tour" above the AGENDA / LIVE /
REPORT tabs (under the "Coming soon" notice while that shows), at the panel's width, with an ×.
Nothing scrolls sideways.
Evidence: screenshot; PostHog `guide_welcome_shown` (`surface: "zoom"`).

### GD-02 · auto · The tour walks today's panel
Do: go to REPORT. Click "Take the tour". Click Next through every step, then Done. Refresh app.
Expect: the panel goes to LIVE and dims; a blue ring circles one thing at a time, with a white card
beside it (never over it) reading "1 of 6" to "6 of 6": the AGENDA / LIVE / REPORT / POLL tabs,
the POLL tab on its own ("Poll, at the end": the vote for Best Table Topics Speaker, Best Speaker
and Best Evaluator; FLAGS_FORCE "1" has `polls` on), the role and speaker fields, the timer with its Preview colours, START and RESET, and the Clear Background /
display mode row, whose card says the tour is in the display menu any time. A click on START under
the dim does nothing, and the video keeps its colour. Done removes the dim and the ring. The
"New here?" note went at the first click and is still gone after Refresh app.
Evidence: screenshots of each step; PostHog `guide_opened` (`look: "classic"`,
`source: "welcome"`), then `guide_closed` with `step: 6, steps: 6, completed: true, how: "done"`;
`localStorage.toastmaster_guide_welcome_closed` is "1".

### GD-03 · auto · The display menu has it any time
Do: put `toastmaster_prompts` back and Refresh app. Open the display menu (the "Timer + Camera"
button). Click "Take the tour". Press Escape on step 4.
Expect: no "New here?" note (the device has timed speeches). The menu ends with "Take the tour ·
A quick walk through this panel", under "Show my own background". The click closes the menu and
starts the tour at "1 of 6"; Escape ends it on the timer step.
Evidence: PostHog `guide_opened` (`look: "classic"`, `source: "menu"`), then `guide_closed` with
`step: 4, completed: false, how: "escape"`.

### GD-04 · auto · ⋯ → Take the tour on the new look
Do: with FLAGS_FORCE "1,pro=0", open the Agenda tab. ⋯ → Take the tour. Click Next through every
step, then Done.
Expect: ⋯ lists "Take the tour" above "How-to videos". The panel goes to the Timer tab and dims; the
ring and card walk "1 of 7" to "7 of 7": the Agenda / Timer / Report / Poll switch, the Poll tab on
its own ("Poll, at the end"; `polls` is on with "1,pro=0"), the speaker and role
row, the 16:9 preview with its colour dots, Start and Reset, the Look & sound rows, and ⋯, whose
card says the tour is there any time. Focus goes back to ⋯ at the end. The new-look banner, if it
still shows, is untouched.
Evidence: screenshots; PostHog `guide_opened` (`look: "new"`, `source: "menu"`), then
`guide_closed` with `step: 7, steps: 7, completed: true`.

### GD-05 · auto · The tour never starts by itself for a known account
Do: with any FLAGS_FORCE, close the app (Apps → Close all) and open the timer again as the test
account. Wait 10 seconds on the LIVE tab.
Expect: the session identifies the account as before (club, plan and flags as usual), and no tour
starts by itself: the panel opens undimmed. The "New here?" note shows only if the device has never
finished a speech.
Evidence: `seen:zoom:<uid>` in dev's PROFILES unchanged by the open (its value is the seeded or the
first one); PostHog has `$set` `zoom_identified: true` for the open and no `guide_opened` with
`source: "auto"` and no `first_open_auto_tour` for the account.
Run 2026-12-08 (feat/new-look-banner 2f34f62 on dev, bundle index-BKUAUlZE.js, FLAGS_FORCE "0" as
committed; Zoom on macOS, the test account's usual webview): GD-05 passes. Today's panel opened
undimmed and stayed so for 10 s; `seen:zoom:<uid>` kept its seeded value; PostHog has `$set` with
`zoom_identified: true` at 13:52:07 UTC and no `guide_opened` or `first_open_auto_tour`. Only
GD-05 ran, so the spec stays a draft. Log: test-runs/2026-12-08-guide-auto-tour/run.md.
Rerun 2026-12-08 on 78a4d77 (the check moved off sign-in to `POST /api/zoom/first-open`, first open
only; bundle index-Daqc940S.js): GD-05 passes again. The session identified the account
(`zoom_identified: true`, 14:54:36 UTC), the panel stayed undimmed for 10 s, the Worker tail shows no
`/api/zoom/first-open` request from this used device, the record is unchanged, and PostHog has no
`guide_opened`. Log: test-runs/2026-12-08-guide-auto-tour-2/run.md.

## Not covered
- Reviewed against "Use the new look" in the display menu (`feat/new-look-way-back`, 2026-12-24,
  `OverlayModeMenu.jsx`): while `new_look` is on, that item sits under "Take the tour" and ends the
  menu ([new-look](new-look.md) NL-33). GD-03 runs with `new_look` off, where the menu still ends with
  the tour, so no step moves. Panel UI only, no Zoom run: `e2e/zoom.guide.spec.js` (the tour from the
  menu) and `e2e/zoom.new-look.try.spec.js` (the new item) stand in.
- The POLL tab for everyone (`feat/polls-locked`, 2026-12-08): the tab always shows, locked until
  `polls` and Pro are the user's ([meeting-polls](meeting-polls.md) MP-24), so the tour's Poll step
  is no longer tied to the flag. Today's panel's tour is six steps and design B's seven for
  everyone. GD-02 to GD-04 ran with `polls` on (FLAGS_FORCE "1…"), so their counts stand. The
  step now ends "Running a poll is Pro; voting is free." Stand-ins: `e2e/zoom.guide.spec.js`,
  `e2e/zoom.new-look.banner.spec.js` and `e2e/zoom.new-look.try.spec.js` (the counts), and
  `GuideTour.test.jsx`, `App.guide.test.jsx` and `b/NewLookShell.test.jsx`. Not run in Zoom.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `GuideTour.jsx` gains a `tour` prop for the Pro tour (its own steps in `guideSteps.js`, `PRO_GUIDE_STEPS`, and `tour: "pro"` on its two events). The panel's tour, its steps and its events are unchanged. [pro-help](pro-help.md) PH-02 and PH-03 cover the Pro tour.
- Added 2026-12-08: the tour starts by itself, once, for someone new: the app's first open on the
  device (`utils/firstOpen.js`: no `toastmaster_*` or PostHog `ph_*` key in storage before the app
  wrote any) **and** an account the Worker has never seen (`POST /api/zoom/first-open`,
  `worker/seen.js`, seeded with the accounts PostHog knew). Signed-in, not a guest, timer idle.
  Latency: sign-in (`/api/zoom/session`) does none of it. The check is one request after the
  session answers, made only on a device's first open; a used device never makes it, and the app
  gives up on it after 5 s. Start-up's storage scan costs 0.0004 ms (5 keys) to 0.015 ms (200).
  The started-by-itself half needs a Zoom account the Worker has never seen and an empty webview,
  which this Mac cannot make on demand: Playwright stands in (`e2e/zoom.guide.spec.js` "the tour
  starts by itself for someone new": once on a fresh device with a new account; never for a seen
  account, a used device, a guest, or a second open), with `App.guide.test.jsx`,
  `firstOpen.test.js`, `seen.test.js` and `routing.test.js` (the endpoint on the `zoom.` host).
  GD-05 checks the session still identifies in Zoom, a used device asks nothing, and no tour
  starts.
- Reviewed against "today's panel by default" (2026-12-07): `new_look` itself now gates the old-look
  banner's "Try the new look" (the `new_look_try` flag is gone), and design B is opt-in until
  January 30. GD-01 to GD-03 need `new_look` off; GD-04 needs the device on design B (needs
  updated). No step moves.
- Reviewed against "Try the new look" (2026-12-07): while `new_look_try` is on, today's panel shows
  the old-look banner (`components/OldLookBanner.jsx`, new-look NL-27) instead of "New here?", and
  its "Take the tour" starts this tour with `source: "banner"`. `GuideWelcome.jsx` now reads the
  device's look choice instead of the opt-out key. GD-01 to GD-03 need `new_look_try` off (needs
  updated); no step moves. Stand-in for the banner's tour: `e2e/zoom.new-look.try.spec.js`.
- Added 2026-12-07 with the tour for today's panel and the menu entries in both looks. Panel UI
  only: no SDK call is new or moved, and the tour only reads where the panel's parts are, so no
  Zoom run yet; the release check runs it. Stand-ins: `e2e/zoom.guide.spec.js` ("New here?" at 360
  and 400 px; the ring around each of the five targets with the card beside it; the note gone
  after the tour and after its × across a reload; the display menu's entry for a device with
  speeches; a click on START held by the dim) and `e2e/zoom.new-look.banner.spec.js` (Learn more's
  six steps; ⋯ → Take the tour from the Agenda tab, focus back on ⋯). PostHog events in
  `GuideTour.test.jsx`, `GuideWelcome.test.jsx` and `App.guide.test.jsx`.
- The tour while a speech runs: it circles STOP and FINISH instead of START and RESET, and the
  colour dots are left out of the timer step. Not stepped here or in Playwright.
- Design B has no "New here?" note: its banner's Learn more is the first offer (new-look NL-25).
- The Poll tab in the tour (`fix/tour-poll-voice-gap`, 2026-12-08): with `polls` on, both tours
  ring the POLL / Poll tab right after the tabs ("Poll, at the end"); with it off the step is left
  out before the tour starts, so the tour never waits for it. GD-02, GD-03 and GD-04 count one step
  more, since FLAGS_FORCE "1" turns `polls` on. Panel UI only: the step reads where the tab is, no
  SDK call is new or moved, so not rerun in Zoom; the release check runs it. Stand-ins:
  `e2e/zoom.guide.spec.js` ("with meeting polls on, the tour shows the POLL tab right after the
  tabs": "2 of 6", the ring around the tab, the card beside it) and
  `e2e/zoom.new-look.banner.spec.js` (the same on design B, "2 of 7"), Chromium and WebKit; the
  flag gate in `GuideTour.test.jsx`.
