---
id: timer-sounds
title: Timer sounds (card-change chime or voice, break music, your own music)
status: stale
covers:
  - packages/shared/timerSounds.js
  - packages/shared/breakMusic.js
  - packages/shared/musicLibrary.js
  - apps/zoom-app/src/components/TimerSounds.jsx
  - apps/zoom-app/src/components/SoundsModal.jsx
  - apps/zoom-app/src/components/SoundsPanel.jsx
  - apps/zoom-app/src/hooks/useSounds.js
  - apps/zoom-app/src/hooks/useEntitlement.js
  - apps/zoom-app/src/components/LiveTab.jsx
  - apps/zoom-app/src/hooks/useLiveTimer.js
automated:
  - packages/shared/__tests__/timerSounds.test.js
  - packages/shared/__tests__/musicLibrary.test.js
  - apps/zoom-app/src/components/TimerSounds.test.jsx
  - e2e/zoom.timer-sounds.spec.js
  - e2e/web.timer-sounds.spec.js
needs:
  - dev deployed
  - FLAGS_FORCE "1" on dev (`pro` and `sounds` on); "0" for TS-09 only; "1,new_look=0,sounds=0"
    (per-key, plan 13 Phase 0) for TS-08 only
  - a free account, then a Pro one (club code via /pro/<CODE>, or a subscription)
  - speakers or headphones on the test computer
  - a second participant on another computer, for TS-07 only
  - for TS-12, the 9-second test tone `e2e/zoom-client/fixtures/timer-sounds/break-tone.m4a`,
    copied to `~/Downloads/break-tone.m4a` so Zoom's file dialog opens near it
  - for TS-14 only, FLAGS_FORCE "1" and the device on design B ("Try the new look" first: design B is opt-in until January 30); every other step "1,new_look=0"
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: never
verified_on: never
---

# Timer sounds (card-change chime or voice, break music, your own music)

The Pro sound feature from #105. Sound comes out of the Zoom webview on the timer's own
computer; no Zoom Apps API plays it into the meeting. Unit tests prove when the engine is
asked to play. Only a real client proves that the webview is allowed to make sound at all,
and only a second participant proves that "Share sound" carries it.

Since feat/sounds-voice-music the card change can be a chime or a voice (the computer's own
speech synthesis saying "Green", "Yellow, yellow", "Red, red, red"); break music has seven
built-in tracks, played one at a time or shuffled, and the user can add up to ten audio files
of their own, kept in the webview's IndexedDB on this computer.

## Purpose
Catches a webview that blocks Web Audio (autoplay policy), so the chime is silent in Zoom
while it works in a browser. Also catches music that keeps playing after a break ends, a
free user who can switch sounds on, a Sounds button that hides instead of locking, a lock
that sells Pro before Pro can be bought, and a chime that stops when the timer switches tabs.
Since the voice and your own music: a webview with no speech synthesis (the voice silently
falls back to the chime), a file dialog that Zoom does not open, and own tracks that do not
survive closing the app (IndexedDB not kept by Zoom's webview).

## Steps

### TS-01 · auto · Sounds button and the locked modal on a free plan
Do: open the app on a free account. On the Live tab, with the timer stopped, click the
speaker icon to the right of the Card Images icon under the preview colours.
Expect: the speaker icon is grey with a small lock, and hovering it shows "Sounds are a Pro
feature. Upgrade to Pro to use them." It opens a "Sounds" modal with a Pro tag and a lock,
the text "Sounds are a Pro feature.", and greyed-out controls with a lock beside each
title. The checkboxes cannot be ticked, and hovering them shows the same tooltip.
Evidence: screenshot; `localStorage.toastmaster_sound_settings` is absent or has
`"cues":false`.

### TS-08 · auto · Locked for Pro while only the `sounds` flag is off
Do: on a Pro account, with `pro` on and `sounds` off (since plan 13 Phase 0, FLAGS_FORCE
"1,new_look=0,sounds=0" on dev; FLAGS_FORCE "0" turns `pro` off too, which is TS-09), open the
Live tab and click the speaker icon.
Expect: the icon is shown, grey with a lock. The modal opens with "Hold tight! Sounds are
coming soon." and no Upgrade link, and its controls cannot be used.
Evidence: screenshot.

### TS-09 · auto · Sounds say "coming soon" to everyone while the `pro` flag is off
Do: with FLAGS_FORCE "0" on dev, open the Live tab and click the speaker icon, on any
account: free, or the Pro account from TS-08 (a subscription, a grant, or a club on this
device).
Expect: the icon is grey with a lock, and hovering it shows "Hold tight! Sounds are coming
soon." The modal says the same, never "Sounds are a Pro feature.", has no Upgrade link, and
its controls cannot be used. The footer shows no Pro chip. Pro cannot be bought while the
`pro` flag is off, so nobody is told sounds are a Pro feature; the plan alone unlocks
nothing. Production stays in this state (with `sounds` on) until Pro launches.
Evidence: screenshot; `GET /api/me?flags=1` shows `"pro":false`.

### TS-02 · human · Test sounds are audible in the Zoom webview, chime and voice
Do: on a Pro account, open Sounds. With Chime picked under "Sound when the card changes",
click Test: Green, Yellow, Red. Then pick Voice and click them again.
Expect: with Chime, one, two, then three soft rising notes. Not loud, no clicks or
distortion. Picking Voice says "Green" at once; then the buttons say "Green", "Yellow …
yellow", "Red … red … red" in an English voice, each word on its own with a clear half-second
pause before the next (easy to count). A click while it is still talking cuts it off, and the
words it had still to say are not said.
Evidence: the user confirms by ear (audio cannot be read from a screenshot).

### TS-03 · human · A sound at each card during a real speech
Do: tick "Sound when the card changes" (Chime picked) and close the modal. Pick Custom with
green 0:05, yellow 0:10, red 0:15. Start. At 0:07, switch to the Agenda tab. Reset, pick
Voice in Sounds, and run it again.
Expect: one note at 0:05, two at 0:10 (heard while on Agenda), three at 0:15. Reset makes
no sound. On the second run the voice says "Green" at 0:05, "Yellow … yellow" at 0:10, "Red …
red … red" at 0:15, with the half-second pauses of TS-02.
Evidence: the user confirms by ear; PostHog `sound_settings_changed` with
`setting: "cues"`, `value: true`, then `setting: "cueStyle"`, `value: "voice"`.

### TS-04 · human · Break music plays, pauses and stops at 00:00
Do: tick "Music during breaks", leave "One track" on Music box. Pick Take a Break, set
Custom to 0:30, Start. After 10 s, Stop, then Start again.
Expect: a cheerful music-box loop while it counts down. It stops on Stop and resumes on
Start. It stops at 00:00 (red).
Evidence: the user confirms by ear.

### TS-05 · auto · Settings survive closing the app
Do: close the app and reopen it from the Apps menu. Open Sounds.
Expect: the cue and music checkboxes, Chime or Voice, One track or Shuffle, the track and
the volume are as left in TS-03/TS-04. (Your own music's reopen is TS-12.)
Evidence: `localStorage.toastmaster_sound_settings`, e.g.
`{"cues":true,"cueStyle":"voice","music":true,"track":"music-box","shuffle":false,"volume":0.7,"myTracks":[]}`.

### TS-06 · human · Volume slider
Do: drag Volume to the far left and release, then to the middle and release.
Expect: silence at the far left. A single green note on release in the middle.
Evidence: the user confirms by ear.

### TS-07 · human · The speaker hears the chime through Share sound
Do: a second participant joins from another computer. Share the screen with "Share sound"
on, then run the Custom speech from TS-03. Repeat while sharing the stage with the app's own
share (Timer Stage).
Expect: the second participant hears the chimes with screen share plus Share sound, and the
voice too once Voice is picked (speech synthesis plays through the system's output, which
Share sound captures). Record whether the app's own share carries sound. The modal's tip only
promises the former.
Evidence: the second participant confirms; note the result for each share path in the run
log.

### TS-10 · auto · Zoom's webview can speak
Do: on a Pro account, open Sounds and pick Voice under "Sound when the card changes".
Expect: Voice is selected and its description reads "Says “Green”, “Yellow, yellow”, then
“Red, red, red”, in this computer’s voice." No amber "This computer has no voice to speak
with, so it chimes instead." appears: the webview has speech synthesis. (If the note shows,
the voice falls back to the chime in Zoom; record it and report it, it is not a pass.)
Evidence: screenshot of the Sounds panel with Voice picked.

### TS-11 · auto · Every built-in track, one at a time or shuffled
Do: under "Music during breaks", open the track list. Pick Lo-fi chill, then Preview music,
then Stop. Pick Shuffle, Preview music, then press Next twice. Stop, and pick One track.
Expect: the list has Music box, Lounge jazz, Lo-fi chill, Sunny marimba, Calm ambient, Upbeat
pop, Garden waltz under "Built-in". With Shuffle the list hides and reads "All 7 tracks,
built-in and your own, in a random order." (8 after TS-12); while it previews, "Now: <track>"
shows beside Next, and each Next shows a different track.
Evidence: screenshots of the list, and of "Now:" before and after each Next;
`toastmaster_sound_settings` has `"shuffle":true` while Shuffle is picked.

### TS-12 · auto · Add your own music through Zoom's file dialog
Do: with the test tone at `~/Downloads/break-tone.m4a`, click "Add your music". In Zoom's
file dialog go to Downloads (Cmd+Shift+G, `~/Downloads`, Return), pick break-tone.m4a and
press Open. Then close the app, reopen it from the Apps menu, and open Sounds.
Expect: Zoom opens the system file dialog. Within a second or two "Your music" lists
"break-tone", and the track list has picked it under "Your music". After the reopen it is
still listed and still picked. No red message appears under the button.
Evidence: screenshots; `toastmaster_sound_settings.myTracks` is
`[{"id":"mine-…","name":"break-tone"}]` and `track` is that id; PostHog
`music_track_added` with `type: "audio/x-m4a"` (or `audio/mp4`).

### TS-13 · human · Your music plays, alone and in the shuffle
Do: with break-tone picked, Preview music. Stop. Pick Shuffle and Preview, pressing Next
until "Now: break-tone" shows. Stop. Then remove break-tone (the bin beside it).
Expect: the test tone (six rising and falling notes, three times) plays on Preview, and again
when the shuffle reaches it. After Remove it leaves the list, and the track list is back on
Music box.
Evidence: the user confirms by ear; screenshot after Remove; `myTracks` is `[]`.

### TS-14 · auto · Design B names the shuffled track and skips on Next
Do: with FLAGS_FORCE "1" (design B), Shuffle and music on, pick Take a Break from the role
chip and Start. Press Next on the music line under the card, then Stop music.
Expect: the line reads "Break music" over the track's name, in full, with Next and Stop music; Next
changes the track name; Stop music reads "Break music stopped" and Next goes away.
Evidence: screenshots before and after Next.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech applies to it
  and no longer stops the clock, in `useLiveTimer.js`. The cues follow the colours as before: one cue when a new time is already passed
  while the clock runs, none when the card goes back. In a pause the card takes the colour with no cue, and CONTINUE does not play it
  later. A colour that comes in the second after the last key plays its cue, though the new times may take the colour back;
  no step moves. timer-core TC-33 covers it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): times set by hand for the Custom role stay after a tab visit, in `useLiveTimer.js`.
  It only changes which times a Custom speech has: the cues follow the colours as before;
  no step moves. timer-core TC-32 and new-look NL-34 cover it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `useLiveTimer.js` reads
  min:sec or seconds from the shared setting instead of a copy of its own. It only says how times are typed: the cues and the break music are unchanged;
  no step moves. `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)") stand in. Not rerun.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): `LiveTab.jsx`'s buttons, Sounds among them, get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` stands in. Not rerun.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): the count-up's − and + now move by 0.09 of the frame's height, up to 0.45 instead of 0.33, and a
  time field's arrows move the seconds by 15. When a sound plays is untouched; no step moves.
- Reviewed against the timer going on while Zoom covers the app (`fix/colours-while-app-covered`, 2026-12-24): a cue follows the colour, so with
  Zoom's Chat over the app it is now asked for on time instead of when the app is shown again. No step here covers the app,
  so no step moves. Whether Zoom lets a covered app make the sound is not checked.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `LiveTab.jsx` renders the dev-only bench panel at the top of the LIVE tab, and only in a build with `VITE_ENABLE_COLOR_BENCH=true` (never the dev server, e2e or production). No step moves. Stood in for by `ColorBenchPanel.test.jsx`.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): `useLiveTimer.js` tags RESET and the eraser so the overlay layer can time them. Sounds and when they play are untouched; no step moves.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): only `zoomSdk.js` changes. Sounds and when they
  play are untouched; no step moves.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): only `zoomSdk.js` changes. Sounds and when they
  play are untouched; no step moves.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): only `zoomSdk.js` changes.
  Sounds and when they play are untouched; no step moves.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): `useLiveTimer.js` changes
  only what the panel says after Don't Allow or no answer to Zoom's prompt, or when there was nothing left to take off.
  Sounds and when they play are untouched; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): `zoomSdk.js` changes which card
  goes up after the prompt. `useLiveTimer.js`, sounds and when they play are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): `useLiveTimer.js` changes which card a
  mode switch puts up. Sounds and when they play are untouched; no step moves.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `useLiveTimer.js` now watches the club badge (the `pro` flag, the club and its logo) and, when it changes under a card already on the video, calls `repaintClubBadge` in `zoomSdk.js`, which waits for any push in flight and repaints only a stale badge: the filter frame in Timer Only, the foreground layer in Timer + Camera, never the background. No sound step touches the video, so no step moves. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Reviewed against the custom-card hold (`feat/pro-gating` c9adb3c, 2026-12-09): `useLiveTimer.js` also re-pushes the card when the load-time hold on a custom set ends (`customCardSetsPending`, at most 4 s). Only a device with a custom card set chosen sees a difference (Classic for about a second at load); no step here uses one, so no step moves. `cardImages.test.js` and club-card-sets CC-10 cover it.
- Reviewed (`feat/pro-list-club`, 2026-12-09): `useLiveTimer.js` now also tells the card subscribers when custom card
  sets lock or unlock with the plan (`customCardSetsLocked`), which re-pushes the card exactly
  as a pick does; no timing, colour or sound step moves. The locked card on real video is
  [club-card-sets](club-card-sets.md) CC-10. Not rerun for it.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `LiveTab.jsx`'s Sounds button gains `data-tour="pro-sounds"` (the Pro tour's first step), and the Pro sheet's "Open" on Sounds opens this dialog ([pro-help](pro-help.md) PH-01, PH-02). The sounds themselves are untouched; no step moves.
- Reviewed against the guided tour (2026-12-07): `LiveTab.jsx` only gained `data-tour` marks
  and boxes for the tour, and the display menu a "Take the tour" item. The Sounds icon stays
  beside Card Images; no step moves.
- Production's exact pre-launch state, `sounds` on with `pro` off, for a free account.
  FLAGS_FORCE sets both flags together, so TS-09 runs with both off; the lock text is the
  same either way. `e2e/zoom.announcement-banner.spec.js` and the unit tests cover that pair.
- Meeting polls (#80, `LiveTab.jsx` passes poll winners to the Stage). Reviewed 2026-11-15: no
  effect on sounds; see [meeting-polls](meeting-polls.md). Not rerun for it.
- The Content-Security-Policy TS-12 depends on (`media-src 'self' blob:` in `ZOOM_CSP`,
  `worker/index.js`) is not in `covers`: any Worker change would drift this spec.
  `worker/csp.test.js` guards it instead.
- Licensed break music shipped as files under `apps/zoom-app/public/music/`. None ships;
  the seven built-in tracks are synthesized. File playback itself is covered by your own
  music (TS-12, TS-13) and by `e2e/zoom.timer-sounds.spec.js`.
- Which voice speaks. The engine picks an English voice, the system default first; Machine B
  (Windows, Chinese UI) may have none and then reads the English words in its own voice.
  `pickCueVoice` is unit-tested; the voice heard is not checked.
- A track over 20 MB, an eleventh track, a file that is not music: refused before anything
  is stored. Unit tests (`musicLibrary.test.js`) and `e2e/zoom.timer-sounds.spec.js` cover
  them in Chromium and WebKit.
- The web timer's chime and voice (`apps/web/src/components/TimerSounds.jsx`). It runs in a
  plain browser, which `e2e/web.timer-sounds.spec.js` covers.
- Sound on Zoom mobile and web clients.
- START's `timer_started` analytics, including `audience_size` (#107). See
  [timer-core](timer-core.md) TC-10 to TC-12.
- A club card set re-pushing the card mid-speech (`LiveTab.jsx`). The chime follows the
  status (`cueForStatusChange` in `TimerSounds.jsx`), not the artwork, so it does not
  chime. See [club-card-sets](club-card-sets.md).
- The Live tab refusing an agenda row that needs a role (#91, `LiveTab.jsx`). Reviewed
  2026-11-13: it changes which speaker loads, not the sounds; no step here loads an agenda
  row. See [timer-core](timer-core.md) TC-13. Not rerun for it.
- The Live tab's speaker controls (#168, timer-core TC-14). Reviewed against 20fe27c:
  `LiveTab.jsx` and `useLiveTimer.js` changed only the speaker controls; no sounds step moves.
  Not rerun.
- Reviewed against #168's verify fixes (review round 1): the speaker controls keep a staged
  edit and the row let go of for a quick timing in the timer context across tab switches, and
  hide "Back to agenda" while a quick timing runs; no sounds step moves. Not rerun.
- Reviewed against #168's order fix (be25a33): speakers added during one speech now keep the order
  added (the Live tab's add controls only); no sounds step moves. Not rerun.
- RESET clearing the speaker's name in the shared timer state too (`useLiveTimer.js`,
  2026-11-21). Reviewed: it changes the name, not the status the chime follows; no step here
  depends on the name. See [timer-core](timer-core.md) TC-15. Not rerun for it.
- RESET also letting go of the agenda row and taking the role's current rules
  (`useLiveTimer.js`, 2026-11-25). Reviewed: TS-03's Reset is on Custom, whose rules it keeps,
  and the chime follows the status, not the speaker. See [timer-core](timer-core.md) TC-15.
  Not rerun for it.

Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally): TS-09 passed with FLAGS_FORCE "0" on the club Pro device
(the footer now shows the locked "Pro" coming-soon button, as on dev since 2026-11-14), and
TS-05 with "1,new_look=0" after several closes, reopens and a Refresh app. Not run: TS-01 (no
free account on the test Mac), TS-08 (needs FLAGS_FORCE cleared and `sounds` targeted off in
PostHog), and the human steps. Log: test-runs/2026-11-16-design-b-new-look-2/run.md.

Run 2026-11-19 (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed); today's panel): TS-05 passed with FLAGS_FORCE "1,new_look=0" (Music
unticked, survived a close and reopen, re-ticked); TS-08 passed with "1,new_look=0,sounds=0"
(grey locked icon, "Hold tight! Sounds are coming soon.", no Upgrade link, amber Pro in the
footer); TS-09 passed with "0". TS-01 not run (needs a free account); TS-02/03/04/06/07 human
(audio). Still stale for TS-01 only. Log: test-runs/2026-11-19-design-b-stack-final/run.md.

Run 2026-12-07 (feat/sounds-voice-music e95d249, then 23b3b27; dev ce59fb83 → 5d97ea79 with
"1,new_look=0", aa7faf7d with "1" for TS-14; Mac Zoom, BETA entry, club Pro device). TS-10 passed:
no "no voice" note, so Zoom's macOS webview has speechSynthesis. TS-11 passed (7 tracks in
order; shuffle Now: Sunny marimba → Calm ambient → Music box). TS-12 failed first with "That
file can't be played here": the zoom. CSP had no `media-src`, so blob: audio fell back to
`default-src 'self'`. Fixed in 23b3b27 (`media-src 'self' blob:`, guarded by
`worker/csp.test.js`); TS-12 passed on 5d97ea79, own track kept across a close and reopen. TS-05
and TS-13's on-screen part passed. TS-14 ⚠️: works, but at the sidebar's width the line showed
"Break music is playing: …" without the name. Fixed after the run (the name on its own line;
Playwright checks it at 362 px in Chromium and WebKit); not rerun in Zoom. Not run: the human
audio steps (TS-02/03/04/06/07, TS-13's listening part) and TS-01/08/09 (lock text unchanged).
Still stale for those. Log: test-runs/2026-12-07-sounds-voice-music/run.md.
- Half a second between the voice's words (`fix/tour-poll-voice-gap`, 2026-12-08): said as one
  sentence, "Yellow, yellow" left 50 to 120 ms between the words (measured with the Mac's own
  voice), too quick to count. `packages/shared/timerSounds.js` now says each word on its own and
  waits `SPOKEN_CUE_GAP_MS` (500 ms) after the voice reports it said, or after 2.5 s if it never
  does; a newer cue stops the words still to come. Checked in Playwright's WebKit on macOS with
  the real Samantha voice (the one Zoom's webview picks): `end` comes about 140 ms after a word's
  sound stops ("Yellow" 610 ms start to end, its audio 468 ms), so the gap there is about 0.6 s
  where the comma gave about 0.1 s. This reaches sound in Zoom's webview, so
  TS-02 and TS-03 (by ear) owe a run on this change; until then the stand-ins are
  `e2e/zoom.timer-sounds.spec.js` (Test buttons: "Yellow", "Yellow", then three "Red", each repeat
  at least 800 ms after the one before with a 300 ms word; Chromium and WebKit),
  `e2e/web.timer-sounds.spec.js` (the same at each card during a real speech) and
  `packages/shared/__tests__/timerSounds.test.js` (the 500 ms, the 2.5 s fallback, a cut-off cue
  saying no more words).
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. No call this spec drives changes, so no step moves. [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against `feat/card-pixels` (#266, 2026-12-22): on Windows and Mac a built-in card goes to Zoom as 640x360 pixels instead of by address in Timer + Camera, with the address as the fallback; phones and tablets keep the address (`zoomSdk.js`, `sendsCardsAsPixels`). A cue follows the threshold, not the card's arrival, so no step moves; on a computer the card now lands closer to the cue. Not rerun.
- Reviewed against #374 (`fix/374-role-picked-at-load`, 2027-01-01): `useLiveTimer.js` sets the default role before the panel
  can be used instead of a moment after it is drawn, so a role picked in that moment stays. The SDK calls that set the card, the
  count-up and the callbacks at load are the same, in the same order. Nothing about the sounds changes, so no step moves.
  `LiveTab.firstPick.test.jsx` (both looks) stands in. Not rerun.
