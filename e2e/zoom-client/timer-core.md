---
id: timer-core
title: Core timer in the Zoom client
status: current
covers:
  - apps/zoom-app/src/context/TimerContext.jsx
  - apps/zoom-app/src/components/LiveTab.jsx
  - apps/zoom-app/src/components/TimeInput.jsx
  - apps/zoom-app/src/hooks/useLiveTimer.js
  - apps/zoom-app/src/components/SpeakerInput.jsx
  - apps/zoom-app/src/components/StageSpeakerPicker.jsx
  - apps/zoom-app/src/utils/heartbeat.js
  - apps/zoom-app/src/utils/heartbeatWorker.js
  - apps/zoom-app/src/utils/zoomSdk.js
  - packages/shared/clubBadge.js
  - packages/shared/speakerEntry.js
  - packages/shared/speakersTimed.js
  - packages/shared/timeStep.js
  - packages/ui/SpeakerEntry.jsx
automated:
  - e2e/zoom.timer-flow.spec.js
  - e2e/zoom.time-fields.spec.js
  - apps/zoom-app/src/utils/heartbeat.test.js
  - apps/zoom-app/src/utils/zoomSdk.test.js
  - apps/zoom-app/src/components/LiveTab.test.jsx
  - apps/zoom-app/src/components/LiveTab.firstPick.test.jsx
  - apps/zoom-app/src/components/LiveTab.customTimes.test.jsx
  - apps/zoom-app/src/hooks/useLiveTimer.test.jsx
  - e2e/zoom.speaker-entry.spec.js
  - apps/zoom-app/src/components/LiveTab.speakerEntry.test.jsx
  - packages/shared/__tests__/speakerEntry.test.js
  - apps/zoom-app/src/components/SpeakerInput.test.jsx
  - apps/zoom-app/src/components/StageSpeakerPicker.test.jsx
  - apps/zoom-app/src/context/TimerContext.test.jsx
needs:
  - dev deployed
  - camera on, in a meeting
  - for TC-16, `readout_lane` on (FLAGS_FORCE "1,new_look=0" has it); for TC-17, on in PostHog
    for machine B's account
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: 33d4037
verified_on: 2026-12-31 (Zoom 7.3.0 (93366), macOS 26.7.3, dev e9b6be74 with FLAGS_FORCE "1,new_look=0"; 33d4037 = dev tip with c93e780 (#351), deployed from the Shuhao/toastmusters-task-530cc8a2 worktree with the public PostHog key. Whole-spec run on 8535ecf, 2026-12-30; TC-16, TC-29 and part of TC-31 rerun on 33d4037, see Not covered)
---

# Core timer in the Zoom client

Migrated from `docs/ZOOM_TEST_PLAN.md` Steps 2, 3 and 3b. The free timer must work in a real
meeting: background colours follow the thresholds, the count-up draws on the video, and a
closed webview does not lose the clock.

## Purpose
Catches an app that loads but does not drive the real video: wrong colours, a missing
count-up, a leaked pile of saved backgrounds, or a timer that forgets itself when the
webview is torn down.

## Steps

### TC-01 · auto · App appears in Zoom
Do: Apps in the sidebar, open Toastmaster Timer.
Expect: it loads from the `zoom.` host (`zoom.timer-dev.simple-tech.app` on dev), not `www.`.
Evidence: `reqs.sh` shows the page load on the `zoom.` host.

### TC-02 · auto · Count-up on start, green at the threshold
Do: Live tab, pick "Table Topics: 1–1.5–2 min" (or any short role if the device hides it),
press Start with camera on.
Expect: elapsed time is drawn over the video at once and rises once a second (a virtual
foreground layer, not baked into the background). No colour card before the green threshold;
green from the green threshold.
Evidence: screenshot of the video frame; debug log shows one `setVirtualBackground` call.

### TC-03 · auto · Yellow then red at the thresholds
Do: let the speech run past 1:00 and then 2:00 (use `capture-timeline.sh`).
Expect: yellow at the yellow threshold, red at the red threshold, one background change each.
Never before the threshold: since #88 the tick rounds elapsed time down to the tenth.
Evidence: timeline shots with timestamps. Since #88, PostHog `card_color_applied` per change
(`detect_lag_ms`, `total_ms`, `frame_width` 384). Since 2026-12-17 it also carries
`readout_lag_ms_max` (how far the count-up on the video fell behind the timer, the wait behind
the card push included), `image_source` (`zoom` for a built-in card in Timer + Camera, which Zoom
fetches itself; `memory` once preloaded) and `zoom_client_version`. Since #266 also
`readout_lane` (whether the count-up had its own lane, the `readout_lane` flag), and `fg_wait_ms`
when the card's own foreground push waited for a count-up push still on its way. TC-16 is the
count-up through the change.
Last run (2026-11-01, dev cd97ad0, partial: overlay timing only, 1min role, not the whole spec):
every colour reached the video within one or two 30 fps frames of the sidebar's change;
`detect_lag_ms` 0-32, `zoom_reply_ms` 133-350. Log: test-runs/2026-11-01-overlay-timing/run.md.

### TC-04 · auto · Finish resets the video
Do: press Finish.
Expect: background removed or reset, count-up gone. Zoom may show its own reset prompt;
answer it (see the skill, "Zoom's own dialogs").
Evidence: screenshot after Finish. Since 2026-12-17, PostHog `card_reset_applied` with
`trigger: finish`, `action: remove` (or `blue` with "Show my own background" off). `bg_via:
remove` means the background came off through Zoom's prompt, so `total_ms` includes the time
taken to answer it.

### TC-05 · auto · No per-second backgrounds saved
Do: after the meeting, count the files in Zoom's backgrounds folder (see the skill's
`capture` notes), compared to the baseline taken before TC-02.
Expect: at most four new fixed colour backgrounds. None with a timestamp baked in.
Evidence: file count before and after.

### TC-06 · auto · Timer survives closing the app
Do: start a speech, run ~10 s, close the app with ⋯ → Close current app, wait ~5 s, reopen
from Apps. The Apps panel's own X only hides the app: Zoom keeps the webview, so there is no
reload and no toast (seen 2026-11-11).
Expect: a toast says the timer resumed; elapsed includes the closed seconds; card colour
matches the elapsed time (yellow if the threshold passed while closed).
Evidence: toast screenshot; saved timer state in `localStorage`.

### TC-07 · auto · Paused timer survives closing
Do: pause, close, reopen.
Expect: back paused at the same elapsed time; Continue carries on from there.
Evidence: `localStorage` timer state before and after.

### TC-08 · auto · Reset and Finish are not restored
Do: Reset, close, reopen.
Expect: 00:00, no toast. Same after Finish.
Evidence: no saved timer state in `localStorage`.

### TC-09 · human · Stale session is ignored
Do: leave a saved session over an hour old, then open the app at the next meeting.
Expect: starts at 00:00, no red card. (Needs an hour of waiting, or editing the saved
timestamp in `localStorage`, which the skill may do as a shortcut.)
Evidence: `localStorage` timestamp and the booted state.

### TC-10 · auto · Starting role when Standard Speech is removed
Do: with Standard Speech removed from the role list (Edit Rules, or a club publish without
it), open or refresh the app (⋯ → Refresh app) and press START without touching the role.
Expect: the role picker shows the first role in the list, the "Timing rules" line matches
that role, and START runs the timer. No "Please set timing rules first" warning.
Evidence: screenshot of the picker and the running timer; a `timer_started` event in
PostHog carrying that role.

### TC-11 · auto · timer_started carries the meeting's audience size (#107)
Do: as host, open the app first; if a second participant is available, let them join after
the app is open. Then press START on any role.
Expect: the `timer_started` event for this START has `audience_size` equal to the count in
Zoom's Participants panel at the moment of the press (late joiners included), alongside the
usual `role` and `timing_rules`, and no `speaker_name`. A host-only test meeting gives
`audience_size: 1`; that is accepted as proof the property is attached. With a name in the
field it also has `speaker_named: true` and `speakers_timed`, the number of different names
timed so far in this meeting; without one, `speaker_named: false` and the number unchanged.
No names leave the device, only the numbers. The timer starts at once, not after the
participant read.
Evidence: PostHog `timer_started` for this START (`audience_size`, `zoom_meeting_id`);
screenshot of Zoom's Participants count at the press. Note whether a second participant was
present.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app): with B joined after A's
Timer opened, Participants (2) at the press and `timer_started` `audience_size: 2`. Only TC-11 ran.
Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.

### TC-12 · human · No audience_size for a non-host organizer (#107)
Do: a second Zoom account that is neither host nor co-host opens the app in the same meeting
and presses START.
Expect: the timer runs normally and `timer_started` is sent without `audience_size`. The debug
log shows one "Participant list needs host or co-host" warning for the press.
Evidence: PostHog `timer_started` from that account with no `audience_size`; debug log line.
Human because it needs a second signed-in Zoom account.

### TC-13 · auto · The Live tab does not time an agenda row that needs a role (#91)
Do: Agenda tab → Import Text (one text box since #111; it reads "Name (Role)" lines by itself). Click the textarea and type these three lines
(`cliclick t:` per line, `kp:return` between them), then press Import.
```
Bob (Ice Breaker)
Alex (Table Topics)
Alice (Standard Speech)
```
If the role dropdown hides Ice Breaker or Standard Speech (a club's role list), put two listed
roles in their brackets instead, and for Bob not the first one in the list (that is the
default role, and step 2 must show the role did not fall back to it). Keep "(Table Topics)" for
Alex unless that is listed. Read "Standard Speech" and "Ice Breaker" below as those roles.
Open the Live tab in Timer + Camera or Timer Only. Then:
1. Click the speaker name field and pick "Alex" from the Agenda suggestions.
2. Pick "Bob" the same way. Press Start, let it run about 5 s, press Finish (answer Zoom's
   reset prompt and the PostHog survey as the skill describes).
3. Display mode → Full-Screen Timer. Open the speaker list (the arrow beside the name on the
   stage) and pick "Alex". Open it again and pick "Alice".
Expect:
- After Import: toast "Imported 3 speaker(s). 1 needs a role"; on the Agenda tab only "Alex"
  is highlighted, with "(Table Topics) is not one of your roles".
- 1: a warning toast "Pick a role for Alex on the Agenda tab first". The name field stays
  empty and the role dropdown stays on Standard Speech.
- 2: Bob loads with Ice Breaker. After Finish the same toast shows, the name field is empty,
  and the role dropdown stays on Ice Breaker: not Standard Speech, and not Alex's text.
  Alex is not loaded.
- 3: the toast shows above the stage and the stage's name stays empty. Picking "Alice" puts
  "Alice" on the stage.
Evidence: screenshots of each toast with the name field and role dropdown (and the stage for
3). Page script (or on-screen rows if the inspector is off): `toastmaster_agenda` has Bob
`completed: true`, Alex with `role: "Table Topics"`, no `rules`, `completed: false`. PostHog
from this device: one `speech_finished` with `role: "Ice Breaker"` (Bob's), and only
one `timer_started`, for the same role: Alex was never timed. Neither carries a name.
Then: Display mode back to the one used before (closing the stage lands on Timer Only), and
delete the three rows (Clear All if the agenda held nothing else).
Run 2026-11-13 (5de8185, dev 5b28ba86, Zoom on macOS): passed. The device ran Claude Test
Club's role list, so the lines were "Bob (1min Role)", "Alex (Table Topics)", "Alice (Tech
Tip)" and the default role was ChairToast1. After FINISH the dropdown stayed on 1min Role.
PostHog had `timer_started` / `speech_finished` for Bob only. The stage's speaker list needed a
second click (the first focused the panel). Log: test-runs/2026-11-13-91-live-tab-needs-role/run.md.
Run 2026-11-13 (dev tip 905d8d1, dev 3ce801a6 with `FLAGS_FORCE` "1", Zoom on macOS): TC-01…TC-08,
TC-10, TC-11 and TC-13 passed with the same substitutions; TC-09 and TC-12 not run (human).
Log: test-runs/2026-11-13-pre-master-specs/run.md.
Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally; FLAGS_FORCE "1,new_look=0", Zoom on macOS): TC-01…TC-08, TC-10,
TC-11 and TC-13 passed on today's panel with the same substitutions; TC-09 and TC-12 not run
(human). TC-06's resume toast had faded before the shot; elapsed and colour were right.
Log: test-runs/2026-11-16-design-b-new-look-2/run.md.
Run 2026-11-19 (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed); FLAGS_FORCE "1,new_look=0", dev 0ac2f458, Zoom on macOS): TC-01…TC-08,
TC-10, TC-11 and TC-13 passed on today's panel with the same substitutions; TC-06's toast
'Timer resumed from where it was' was caught this time. TC-09 and TC-12 not run (human). The
device had dropped out of Claude Test Club (expired club token → GET /api/club 401 → leaveClub),
so the card set was its own 'Custom 1' (CLUB BLUE / CLUB RED art) and no club badge drew; no
step here needs the club. Log: test-runs/2026-11-19-design-b-stack-final/run.md.

### TC-14 · auto · On-the-spot speakers: edit in place, add after the loaded row, quick timing (#168)
Deploy with FLAGS_FORCE "1,new_look=0" (today's panel). Agenda tab → Import Text (one text
box since #111), type these three lines (`cliclick t:` per line, `kp:return` between), press Import:
```
Ana (Standard Speech)
Jordan (Ice Breaker)
Cole (Standard Speech)
```
Same role substitutions as TC-13 if the device runs a club's role list; keep a role with
1:00 · 1:30 · 2:00 thresholds (Table Topics Speech, or the club's nearest) for step 2. Live tab,
Timer + Camera, camera on. Then:
1. Click the speaker name field and pick "Jordan" from the Agenda suggestions.
2. Click "Add a speaker after Jordan". In the panel that opens, type "Dana" and pick Table Topics
   Speech, then click "Add Dana after Jordan". Press Start, let it pass 1:00, press Finish.
3. Cole is now loaded. Pick Table Topics Speech in the role dropdown and change the name to
   "Colin". Look at the video and the Agenda tab, then press Return in the name field.
4. Press Start. At about 0:10, click "Add a speaker after Colin", type "Eve", click "Add Eve
   after Colin". At about 0:15 click "Add a speaker after Eve", type "Fay", click "Add Fay after
   Eve". Let it run to about 0:20, press Finish.
5. Click "Switch to quick timing". Type "Guest", press Start, let it run about 5 s, press Finish.
   Then click "Back to agenda".
6. Type any name over Eve's, then click "Undo changes". Click "Switch to quick timing", type "Zed",
   press Return, then Start and Reset. Click "Back to agenda".
7. Display mode → Full-Screen Timer. Type "Evie" in the stage's name field and click "Update Eve
   on the agenda". Click the stage's "+ Add", type "Finn", click "Add Finn after Evie". Close the
   stage.
Expect:
- 1: under the name field a status dot "On the agenda · 2 of 3" (not a button); a "Switch to quick
  timing" text action with "Jordan stays on the agenda, not ticked off"; "Add a speaker after
  Jordan". No filled Update button.
- 2: the panel's role starts on Ice Breaker (the role on the clock); the Add button names "as Table
  Topics Speech"; Jordan's row and the clock stay as they were until Add. After Add: Agenda tab
  order Ana, Jordan, Dana, Cole; Dana loaded with "Timing rules: Green: 1 minute, Yellow: 1 min 30
  sec, Red: 2 minutes"; status "On the agenda · 3 of 4". On real video the count-up runs and the
  card turns green at 1:00, not at Jordan's 4:00. Finish ticks Dana off and loads Cole.
- 3: before Return, "Unsaved changes" shows and the filled button reads "Update Cole on the agenda"
  with "name Cole → Colin · role → Table Topics Speech"; the Agenda tab still says Cole, Standard
  Speech, the rules line still shows Standard Speech's times, and nothing on the video changes.
  Back on the Live tab after the Agenda tab, the name field still says Colin and the role Table
  Topics Speech (the staged edit survives the tab switch). After Return: the Agenda tab shows
  Colin, Table Topics Speech, in Cole's place, and the rules line shows 1:00 / 1:30 / 2:00.
- 4: a toast says Eve comes up after this speech. The count-up keeps running from where it was,
  the card colour on real video does not change or reset, and the name field still says Colin.
  The Agenda tab shows Eve right after Colin. Once Eve is added the opener reads "Add a speaker
  after Eve" (it names the last speaker waiting), and Fay lands right after Eve: Colin, Eve, Fay,
  in the order added. Finish loads Eve.
- 5: status "Not on the agenda"; "Back to agenda" names "next: Eve". The name field labels the
  timer only. While Guest is being timed "Back to agenda" is not offered (loading Eve would reset
  the clock); it is back after Finish. After Finish the Timer's Report has Guest; the agenda is
  unchanged and Eve is not ticked off. Back on the Live tab after the Report tab, "Back to agenda"
  is still there and loads Eve again.
- 6: Undo puts "Eve" back with nothing saved. Return with nothing loaded adds nobody (no Zed row).
  Start never adds or changes a row, here or after any Start above. Back to agenda loads Eve.
- 7: the stage shows the status; after Update the Agenda tab shows Evie in Eve's place; with no
  speech running Finn goes on the timer right after Evie, ahead of Fay.
Evidence: screenshots of each Expect (the status dot, the Update button with its change list, the
add panel, the video at 1:00 in step 2 and at the add in step 4). Page script (or on-screen rows if
the inspector is off): `toastmaster_agenda` after steps 2, 3, 4, 5 and 7. PostHog from this
device: `speech_finished` for Dana (`role` Table Topics Speech), Colin and Guest; no
`speaker_added` from a Start.
Then: delete the rows added here (Clear All if the agenda held nothing else).
Run 2026-11-26 (factory/168 ed3d673, dev eaf2f414 with FLAGS_FORCE "1,new_look=0", Zoom on macOS, device in
Claude Test Club): steps 1-7 passed. The club's role list stood in: Standard Speech = Regular Speech
(5:00/6:00/7:00), Ice Breaker = Tech Tip (3:00/4:00/5:00), Table Topics Speech = 1-2min Role (1:00/1:30/2:00).
The device kept 6 ticked-off rows from earlier runs, so every "N of M" read 6 higher ('8 of 9' for '2 of 3').
Step 2: the real video was blue at 0:03 and green at 1:03 (1-2min rules, not Tech Tip's 3:00). Step 4:
Eve added at ~0:15 and Fay at ~0:34 (toasts 'Eve comes up after this speech', 'Fay comes up after this
speech'; the opener read 'Add a speaker after Eve', then 'after Fay'); the count-up never reset or changed
colour; Agenda Colin, Eve, Fay; Finish (0:54) loaded Eve. Step 6: RESET is offered only once the clock is
stopped, so Stop comes between Start and Reset. To press Return in the name field send
`osascript -e 'tell application "System Events" to key code 36'`; `cliclick kp:return` did not commit the edit.
Zoom asked 'reset your virtual background to none' on the stage and 'delete your video filter' on the way
back to Timer + Camera: Allow both. Finding, not #168: after step 5's Finish, Report → Agenda → Live puts
'Guest' back in the name field (finishCurrentSpeech leaves currentSpeaker; the fix dea6993 is only on
origin/fix/finish-clears-speaker). Not proven: the PostHog lines (this deploy came from outside the main
checkout, so it has no PostHog key; the Report tab shows Dana 01:13 Green, Colin 00:54, Guest 00:15 with
their roles) and `toastmaster_agenda` (the Zoom webview inspector was off; on-screen rows instead).
TC-01…TC-13 were not rerun. Log: test-runs/2026-11-26-168-on-the-spot-speakers-2/run.md.

### TC-15 · auto · FINISH and RESET clear the speaker for good
Numbered TC-14 on this branch until the merge with #168, whose step took that number; the
2026-11-21 and 2026-11-25 run logs call it TC-14.
Seen in the Zoom client on 2026-11-19: after FINISH, switching tabs and back put the speaker
who had just finished back in the name field, and START timed them again under their name (a
second report row). RESET had the same hole.
Do: Live tab, any short role (as TC-02). Click the speaker name field and type
`Spec Speaker` (no Enter, so it is not added to the agenda). Press Start, let it run about
5 s, press Finish (answer Zoom's reset prompt and the PostHog survey as the skill describes).
Switch to Agenda, wait until it shows, then back to Live. Press Start, about 3 s, Finish.
Then type `Reset Speaker`, Start, about 3 s, Stop, Reset, switch to Report and back to Live.
Last, on the Agenda tab add `Reset Row` and pick them on Live. Start, about 3 s, Stop. Open
Edit timing rules, set the short role's green 10 s earlier, Save. Reset, read the phase line,
then Start, about 3 s, Finish; set green back.
Expect:
- After the first Finish the name field is empty and the role dropdown stays on the short
  role. After the Agenda/Live switch the field is still empty, the role unchanged.
- The second speech has no name: the Report tab shows one `Spec Speaker` row, then a row with
  an empty name. No second `Spec Speaker` row.
- After Reset the field is empty, and still empty after the Report/Live switch.
- After the last Reset the field is empty, `Reset Row` is no longer the current agenda row, and
  the phase line shows the green time saved during the pause. The Finish after it adds a row
  with no name and leaves `Reset Row` not done on the Agenda tab.
Evidence: screenshots of the name field after each switch, and of the Report tab. PostHog
from this device: `speech_finished` three times, once per Finish, none with a `speaker_name`;
who spoke is on the Report tab only.
Then: delete `Reset Row` from the agenda. If the Report tab held nothing before this step, Clear
All; otherwise leave the rows.
Run 2026-11-21 (fix/finish-clears-speaker dea6993, dev 0bcc2458, Zoom on macOS): TC-01…TC-08,
TC-10, TC-13 and TC-15 passed (device on Claude Test Club's role list: short role ChairToast1,
TC-13 lines as in the 11-13 run). TC-15: after FINISH and an Agenda/Live switch the field stayed
empty; the next speech was reported with no name (one `Spec Speaker` row); after RESET and a
Report/Live switch the field stayed empty. TC-11 not verified: that deploy was built without
the PostHog key, so no events reached PostHog. TC-09 and TC-12 not run (human).
Log: test-runs/2026-11-21-finish-clears-speaker/run.md.
2026-11-25: TC-15 gained the agenda-row Reset and the rules edit made during a pause (RESET now
lets go of the agenda row and takes the role's current rules). Not run on that code, nor on the
merge with `dev` (c29da41), so `status: stale` until the next run.
Run 2026-11-25 (fix/finish-clears-speaker 0088e3a = e8916e9 + dev 9542633, dev 2cd81298 with
FLAGS_FORCE "1,new_look=0", Zoom 7.2.5 on macOS, role ChairToast1): TC-15 passed in full. FINISH
and RESET left the field empty across Agenda/Live and Report/Live switches; one new `Spec Speaker`
row, then an unnamed one. After a RESET from a pause, `Reset Row` stayed not done through the next
FINISH, and the idle phase line read the green saved during the pause (00:20). PostHog evidence
not verified (worktree build, no key). Only TC-15 ran, so `verified_at` stays on the last full
run. Log: test-runs/2026-11-25-finish-clears-speaker-2/run.md.
2026-11-27: merged with `dev` (#168's on-the-spot speakers, which took TC-14). TC-15 not rerun on
the merge, so `status: stale` until it is.
Run 2026-12-30 (8535ecf = dev tip, dev 135de0a2 with FLAGS_FORCE "1,new_look=0", Zoom for Mac 7.3.0, device in
Claude Test Club, role list stand-ins as in the 11-13 and 11-26 runs): the whole spec. TC-01…TC-08, TC-10, TC-11
(host alone, `audience_size: 1`), TC-13, TC-14 (steps 1-7), TC-15 (both parts), TC-16 (two samples), TC-29 and
TC-30 passed; TC-09, TC-12 and TC-17 not run (human). TC-15: after FINISH and the Agenda/Live switch the field
stayed empty; one `Spec Speaker` row, then two unnamed ones; after a RESET from a pause `Reset Row` stayed not done
through the next FINISH and the idle phase line read the green saved during the pause (00:20); PostHog
`speech_finished` carried no name. The webview inspector was off, so the `localStorage` proofs of TC-06 to TC-08
stand in by the resumed clock, the toasts and the 00:00 boot. Findings, none a failure: TC-16's first green had
`readout_lag_ms_max` 1085 ms in PostHog (yellow 67, red 74; the second sample's shots went up one digit a second
through green and yellow); in min:sec mode the four min:sec pairs of a role row overlap each other at the
sidebar's width, so TC-30's arrows were pressed on the keyboard; dragged to the top right, the largest count-up
sits over the club badge (TC-29); after Clear All the last loaded speaker stays in the name field as "Not on the
agenda". Log: test-runs/2026-12-30-timer-core-refresh/run.md (in the hamlet worktree).
Run 2026-12-31 (33d4037 = dev tip, after c93e780 (#351, #346) and #356's helpers; dev e9b6be74 with FLAGS_FORCE
"1,new_look=0", Zoom for Mac 7.3.0, Claude Test Club, ChairToast1 0:30/0:45/1:00): TC-16 and TC-29 rerun, both pass.
TC-16: shots at 2, 10, 28, 32, 43, 47, 58, 62, 70 s show blue, green 00:32, yellow 00:47, red 01:02 with the count-up whole
and ticking; `card_color_applied` x3: `readout_lane: true`, `readout_lag_ms_max` 125, 55 and 73 ms, camera 1280x720,
`camera_size_source: reported`. TC-29: Timer + Camera (running, red): + three times gives the largest, + dimmed, all five
characters inside the frame; dragged to the top right and the bottom left it stays whole and inside the frame (top right
still sits over the club badge); − five times gives the smallest, − dimmed. Timer Only (started from the smallest size):
+ seven times, then − eight times, each dims at its end, the time goes on, largest and smallest whole on the card. Not
rerun: TC-31 parts 1-5 (they need Windows, see below), the other steps of the 8535ecf run, Windows. Helpers: the orca
backend (background input) drove snap.sh, act.sh, ax.sh and scroll.sh; cliclick only for the two corner drags. Findings:
the first START click after switching to Timer Only only focused the panel (a second click started it); Zoom's toolbar
hid itself and the Apps icon opened the view menu (Window → Always Show Meeting Controls pinned it; the menu item may
still be ticked after the run). `readout_scale_adjusted` arrived once (0.36), not per press. Log:
test-runs/2026-12-31-timer-core-recheck/run.md (in the hamlet worktree).

### TC-16 · auto · The count-up keeps going through a card change (#266)
Needs `readout_lane` on (dev's FLAGS_FORCE "1,new_look=0" turns it on). Timer + Camera, camera
on, count-up shown.
Do: start "Table Topics: 1–1.5–2 min" (or any role with a green threshold under a minute) and
take a `capture-timeline.sh` from 2 s before the green threshold to 4 s after it, then again
around yellow.
Expect: the digits on the video go up once a second straight through each change: no second
is skipped or held while the card changes, and the card still changes once, never before its
threshold. On Zoom for Mac the old stall was short (about 0.4 s), so the shots show the timing
rather than a visible freeze.
Evidence: the timeline shots with timestamps. PostHog `card_color_applied` for each change:
`readout_lane: true`, `readout_lag_ms_max` under 300 (it was about the card's own
`bg_reply_ms` before the lane), one `setVirtualBackground` per colour in the debug log, and no
"Could not push the count-up readout" warning.
Run 2026-12-22 (83a3c01 merged locally with dev b6cf0d0, #281 and #294; dev ec56a738 with FLAGS_FORCE
"1,new_look=0"; Zoom on macOS; ChairToast1 0:30/0:45/1:00): TC-02, TC-03, TC-04 and TC-16 pass. The video was
filmed at 30 frames a second for a whole speech (2,338 frames): the longest gap between two updates of the time
was 1,100 ms. Green, yellow and red showed on the video within 70 ms of the panel. `readout_lane: true`,
`readout_lag_ms_max` 145, 72 and 64 ms, `total_ms` 57 to 87. FINISH left the blue card with no time on it. The
other steps were not run. Log: test-runs/2026-12-22-pr-271-281-mac/run.md.

### TC-17 · human · The same on Zoom for Windows (#266)
Needs `readout_lane` on for the Windows account. The Windows test PC (machine B) runs the
production app, so the owner turns the flag on for its account in PostHog first; that is a
production change, so this step is the owner's.
Do: TC-16 on machine B, Timer + Camera.
Expect: as TC-16. This is the client the lane is for: Zoom for Windows takes about 2 s to apply
a card (`bg_reply_ms` p50 1.9 s, 2026-11-17 to 2026-12-17), and before the lane the count-up
stood still for that long at every colour.
Evidence: machine B screenshots across a change, and its `card_color_applied` events:
`readout_lane: true`, `readout_lag_ms_max` well under `bg_reply_ms`.
Run 2026-12-22 (machine B in the dev app, so no production flag was needed; a build of all the open PRs together,
#298 included; Table Topics 1:00/1:30/2:00): passes. Longest gap 1,066 ms, `readout_lag_ms_max` 99, 98 and 49 ms.
With #298 a card takes about 0.15 s there, so this run did not hold the count-up against a slow card; #294's
benchmark did (cards about 0.93 s, longest gap 1,967 ms with the flag off, 1,100 ms with it on).

### TC-29 · auto · The count-up reaches its largest size in three presses (#335)
Today's panel, camera on, count-up shown at its default size and place (remove
`toastmaster_overlay_time_readout` first if this device has moved or sized it).
Do:
1. Timer Only. Start. On the preview press + beside the count-up until it is off, then − until that is off.
2. The same in Timer + Camera, with the speech running. Then press + three times and drag the count-up to the top right
   corner, then to the bottom left. Finish.
Expect:
- + is off after three presses and − after five more, dimmed, and pressing a dimmed button does nothing. The other button
  still works.
- The count-up on the video changes size within about a second of each press, and is the size last asked for.
- At the largest size all five characters are inside the frame, the card's colour shows all around them, and the time goes
  on every second. In a corner it moves in from the edge and nothing is cut off.
Evidence: screenshots of the video at the default, largest and smallest size in both modes and in both corners;
`toastmaster_overlay_time_readout` (scale 0.45, then 0.06).

### TC-30 · auto · A time field's arrows move the seconds by 15 (#335)
Do: today's panel, role Custom. Where the club's role list has no Custom, use the same fields in "Edit timing rules"
(min:sec) and in Take a Break (both modes) instead, and put their times back after. Hover the seconds of Green and click its up arrow, then its down arrow twice. Type 20 there
and press Tab. Click the up arrow once more. Switch to "seconds" and click Red's up arrow twice. Last, open "Edit timing
rules", press "min:sec" there and press Cancel (#348).
Expect: from 0:30 the seconds go 45, 30, 15. The typed 20 stays, with no browser message about a valid value, and the next
up arrow gives 30. In "seconds" mode Red goes 60, 75, 90. The minutes still move by 1. The rules window opens in
"seconds", as the tab is, and after Cancel the tab's switch and its fields are in min:sec.
Evidence: a screenshot after each part.

### TC-31 · auto · The count-up fits the video when the saved camera size is wrong (#346)
Best on Zoom for Windows (machine B): `b.sh js` can plant the saved size there, and Zoom's HD switch changes what the camera
sends (Logitech BRIO: 1280x720 with HD on, 640x480 with it off). The Mac has no console for the panel, and there neither
HD, Original ratio nor the window's size moves its camera off 1280x720.
Today's panel, Timer + Camera, count-up shown at its default size and place (remove `toastmaster_overlay_time_readout`
first if this device has moved or sized it), HD on. "Plant" is to set `toastmaster_zoom_camera_resolution` and press
⋯ → Refresh app right after. Never turn the video off and on before part 5: that corrects the size by itself.
Do:
1. Saved too big: plant `{"width":1920,"height":1080}`. Start a speech and let it reach green. Finish.
2. Saved too small: the same with `{"width":640,"height":360}`.
3. Nothing saved, a camera that isn't 1280x720: HD off, remove the saved size, Refresh app. Start a speech and let it
   reach green.
4. HD on again with that speech running. Finish.
5. Nothing saved, video off: turn the video off, remove the saved size, Refresh app. Turn the video on, start a speech and
   let it reach green. Finish.
Expect:
- Each time the count-up is whole, at the same place and the same share of the frame as in TC-29's default, from its
  first second. It never jumps to another size during the speech, except in part 4, where it may be off for the second or so
  Zoom takes to send the new size.
- `toastmaster_zoom_camera_resolution` has the size Zoom sends before Start is pressed; in part 5, once the video is on.
- `card_color_applied` has that size in `camera_width` and `camera_height`, and `camera_size_source: reported`.
Evidence: a screenshot of the video for each part; the saved size before and after each refresh; the event's properties.

### TC-32 · auto · Times set for the Custom role stay, and the card shows the times START uses (#379)
Needs Custom in the role dropdown; a club's list may leave it out, so use a device on a list that has it. Today's panel,
Timer + Camera, count-up shown, "seconds", the saved Custom times at 30, 45 and 60.
Do:
1. Role Custom: set Green 15, Yellow 30, Red 45. Open Report, then Live. Press START, let it pass 0:45, Finish.
2. Edit timing rules, set Custom's Green to 20, Save. Pick any other role, then Custom again.
3. Agenda tab, Add Item `Own Times`, role Custom; look at the times, set 15, 30, 45 and add. Pick them on Live, change the
   name to `Own Times 2`, press Return. Press START, Finish after about 3 s.
4. Agenda tab, Add Item `Staged`, any role but Custom. Pick them on Live, pick Custom, set Green 10, open Report, then Live.
   Press "Update Staged on the agenda".
5. Set Custom's saved Green back to 30.
6. Role Custom: set 15, 30, 45 again. Add a speaker `Run 1` on Live, press START, add `Run 2` during the speech, Finish. Do the
   same with `Run 2` on the clock and `Run 3` added.
Expect:
- 1: after Report the fields still read 15, 30, 45 and the phase line "Blue phase (ends at 00:15)". On the video green comes at
  0:15, yellow at 0:30 and red at 0:45, not at 0:30, 0:45 and 1:00. After Finish the fields keep those times.
- 2: after Save the fields still read 15, 30, 45: they were set by hand. After the other role they read 20, 45, 60 and the
  phase line says 00:20.
- 3: the form starts on 20, 45, 60, the saved times. On Live the fields read 15, 30, 45 and the phase line 00:15, before the
  new name and after it. After Finish they read 20, 45, 60 and 00:20: an agenda row's own times go with its speaker.
- 4: after Report the role is still Custom with Green 10 and "Unsaved changes"; only Update puts 00:10 on the phase line.
- 6: `Run 2` and `Run 3` both come up with 15, 30, 45 in the fields and 00:15 on the phase line.
Evidence: a screenshot of the tab after each part, and of the video at 0:16, 0:31 and 0:46 in part 1.
Then: delete the five agenda rows.

### TC-33 · auto · A Custom time changed during the speech applies to it, and the clock runs on (#384)
Needs Custom in the role dropdown, as TC-32, with its saved times at 30, 45 and 60. Today's panel, Timer + Camera, count-up
shown, "seconds", no agenda row loaded. The speech takes what is typed about a second after the last key.
Do:
1. Role Custom, name `Change Times`, START. At about 0:20 set Green 10.
2. Before 0:40: Yellow 90, then Red 120, one after the other.
3. Before 1:10: set Green 200 and wait 5 s, then 0 and wait 3 s. Set it back to 10.
4. Press STOP. Set Yellow 15. Wait 3 s, press CONTINUE, let it run 5 s, Finish.
5. Agenda tab, Add Item `Row Times`, role Custom, 30, 45, 60. Pick them on Live, START, at about 0:10 set Green 5, Finish after
   about 3 s.
6. Pick another role, then Custom: 30, 45, 60 again. START, STOP at about 0:10. Set Green 5 and press the red swatch in one
   command, so that less than a second is between them. Wait 3 s, press the swatch again.
7. CONTINUE. Set Red 90 and close the app at once, within the second if the run can. Open it again, Finish.
Expect:
- 1: the clock runs on from 0:20, STOP stays. Panel and video turn green together within about 2 s of the last key, once, with
  the count-up still on.
- 2: they stay green. The phase line ends at "(ends at 01:30)"; the count-up never goes back.
- 3: "Yellow must be greater than Green" under the fields, which keep 200, then "Green must be greater than 0", and they keep 0.
  The card, the video and the phase line stay as they were, and the clock runs on.
- 4: in the pause panel and video turn yellow within about 2 s, and the elapsed time does not move. After CONTINUE it goes on from
  there, still yellow. Finish clears the video. The Report tab has one `Change Times` row: the whole time, Yellow, no comment.
  Back on Live the fields read 10, 15, 120, and so does the next START.
- 5: green within about 2 s. The Report tab has a `Row Times` row, Green. On the Agenda tab the row is ticked off and its times
  are still 30, 45, 60.
- 6: panel and video both turn red and stay red, with no green on the video in between. Released, both turn green.
- 7: the speech is there again, running, with the time the app was closed counted in: green, or yellow past 0:45. Red reads 90.
Evidence: screenshots of panel and video before and after each change, and of the Report tab.
Then: delete the agenda row, and the three report rows if the tab held nothing before.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech no longer
  stops the clock. TC-33 is new for it. The speech pushes a card when a new time is already passed, or not passed any more, outside
  the threshold tick and in a pause too, so TC-33 parts 1 to 4 and 6 want a real run; not run yet. A swatch pressed within the
  second after the typing wins on the video, and the saved session has a valid time typed within that second (parts 6 and 7).
  Stand-ins: "the times of a Custom speech under way (#384)" in `LiveTab.customTimes.test.jsx`, and the two #384 tests in
  `e2e/zoom.time-fields.spec.js`, Chromium and WebKit. That push has no threshold to be late for, so it sends no
  `card_color_applied`. A colour that comes in the second after the last key still comes at the old time, and goes back
  when the new times are taken. No other step changes a time during a speech, so none moves. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): Custom's times live with the speaker on the clock instead of in the
  Live tab, which a tab switch takes down. TC-32 is new for it. No SDK call is added or moved, but the thresholds START uses can
  differ from before, so TC-32 part 1 wants a real run; not run yet. Stand-ins: `LiveTab.customTimes.test.jsx` (both looks) and
  "times set for the Custom role stay after another tab was open (#379)" in `e2e/zoom.time-fields.spec.js`, Chromium and WebKit. Also, a
  row loaded after a rules edit shows the edited times on the phase line at once, where it showed its old copy until START
  (`TimerContext.test.jsx`). "Switch to quick timing" before a speech leaves a Custom row's own times with the row, and a new name given on
  the Agenda tab no longer changes the times of a speech under way. TC-14 and TC-15 read the same as before. Not rerun.
- Reviewed against #374 (`fix/374-role-picked-at-load`, 2027-01-01): `useLiveTimer.js` sets the default role before the panel
  can be used instead of a moment after it is drawn, so a role picked in that moment stays. The SDK calls that set the card, the
  count-up and the callbacks at load are the same, in the same order. Every step that picks a role (TC-02 on) picks it long after the panel is drawn, so no step moves.
  `LiveTab.firstPick.test.jsx` (both looks) stands in. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): the Timer
  tab, the rules window and the Agenda tab's form now read min:sec or seconds from one shared setting, where each
  kept its own copy. TC-30 gains a last part for it. No SDK call, colour or threshold changes, so not the Zoom-only
  surface: `e2e/zoom.time-fields.spec.js` "the time format changes in the rules window, on the Timer tab and in the
  Agenda tab together (#348)" stands in, in Chromium and WebKit. Not rerun.
- Part run, 2026-12-30, on bab41ca (dev c1c9b90a, FLAGS_FORCE "0"), Zoom for Mac 7.3.0 and Zoom for Windows 7.2.5. Only
  TC-31, so `verified_at`, `verified_on` and `status` stay as they are. Log: test-runs/2026-12-30-camera-size-346/run.md.
  - TC-31 passes on Windows, all five parts; part 2 with the refresh in the middle of a speech, seen on yellow. The size is
    saved at load with no `onMyMediaChange`; at 1280x720 the count-up is about 26% of the frame wide. Dev's build without
    the fix, the same day: 38% with 1920x1080 planted, and small and on top of the card's logo with 640x360. An HD
    change sends 0x0 twice, which the app ignores, then the new size about 1 s later.
  - On the Mac, parts 1 and 5 pass, and part 2 with the video off at the refresh, the size planted by a temporary build
    (part 1 again on 0a021f4, the clean build). Parts 3 and 4 can't be run there. With the video off `config()` gives
    no size; turning it on sends one. Also right in a fresh meeting and with a second person there.
  - Not found out: what made this Mac send 640x360 on the morning of 2026-12-30, or whether the size can change with no
    `onMyMediaChange`. Every change seen on Windows sent one.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): the timer, speaker and stage controls get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` stands in. Not rerun.
- Part run, 2026-12-30, on 307e943 (dev 491080a3, FLAGS_FORCE "0,new_look=1"), Zoom for Mac only. Not the whole spec, so
  `verified_at`, `verified_on` and `status` stay as they are.
  - TC-29 passes in Timer + Camera and in Timer Only: scale 0.18, 0.27, 0.36, 0.45, then + is off; five presses of −
    to 0.06, then − is off. At 0.45 the time is about 64% of the frame's width with the card's colour all round it, and
    whole in the top right and bottom left corners.
  - TC-30 passes on the stand-in fields, as the test club's list has no Custom role: "seconds" 60, 75, 90; min:sec 0,
    15, 30, 45, 30, 15; a typed 20 stays with no message and the next up arrow gives 30; the minutes go 10, 11, 10.
  - Found, older than #335: with 1280x720 saved as the camera's size while Zoom sent 640x360, the count-up in
    Timer + Camera was twice too big and ran off the right edge, at the default size too. Turning the video off and
    on put it right. Fixed by #346: TC-31.
  - Not run: Zoom for Windows.
- Part run, 2026-12-23, the release check for #303: dev 66a954e with FLAGS_FORCE "0", so with
  `readout_lane` off, as production runs it. Zoom for Mac 7.3.0 (93366) and Zoom for Windows. Not the whole
  spec, so `verified_at`, `verified_on` and `status` stay as they are.
  - TC-02 and TC-03, on both: the count-up runs from the first second, and green, yellow and red are
    on the video within 100 ms of the panel. The longest gap between two updates of the time was
    1.10 s on the Mac and 1.17 s on Windows. `card_color_applied`: 80 to 114 ms on the Mac, 159 to
    307 ms on Windows, `readout_lane: false`, `pipeline: background_imagedata`.
  - TC-04, on both: FINISH shows the blue card with no time. TC-20, on the Mac: the speech left
    Zoom's saved backgrounds as they were.
  - Not a step: Timer + Camera to Timer Only during a speech, with Don't Allow on Zoom's prompt. On
    both, the count-up left the video at once, no frozen time stayed, and Timer Only then showed one
    live time.
  - Found: on the Mac, green came due while that prompt was open, and the video then showed the blue
    card until yellow. `setOverlayMode` puts back the card that was up when the mode was pressed,
    not the one due once the prompt is answered. Production had the same bug before this release.
    Fixed by #307, which came after it: TC-21, passed on the Mac and on Windows the same day.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `zoomSdk.js` adds `addOverlayTimingListener` (the timing events also go to listeners) and `setReadoutLaneOverride` (null by default, so `readout_lane` decides as before). Only the dev-only bench panel calls them, and it exists only in a build with `VITE_ENABLE_COLOR_BENCH=true`. No SDK call changes what it is given or when; no step moves. Stood in for by `zoomSdk.test.js` ("the readout's own lane (#266)": the override and the listener) and `colorBench.test.js`.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `LiveTab.jsx` renders the dev-only bench panel at the top of the LIVE tab, and only in a build with `VITE_ENABLE_COLOR_BENCH=true` (never the dev server, e2e or production). No step moves. Stood in for by `ColorBenchPanel.test.jsx`.
- Reviewed against the mode-switch fix on the same branch (2026-12-22, #266): switching away from
  Timer + Camera now takes effect inside the removal's own turn, so when the user declines Zoom's
  prompt no count-up push held back behind it is left standing on the video. No step declines
  the prompt during a switch, so none moves; `zoomSdk.test.js` "leaves no frozen time behind when
  the removal is declined" covers Timer Only and the stage, with `readout_lane` on and off.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): the redraw of the time in Timer Only, and the push
  after the camera changes size, draw the card last asked for. They drew the one last seen up, so a colour that took more
  than a second was undone or never sent. TC-26 is new. `zoomSdk.test.js` ("a color that takes more than a second to reach
  the video, in Timer Only") covers a tick while the colour is on its way, a colour waiting behind a slow redraw, the
  camera size, a colour Zoom failed to show, one dropped by the eraser, and a client that never answers.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): once the app is shown again,
  the redraw each second goes on with the card on record, which is no longer believed: the next push always runs. TC-27 is new.
  In Timer + Camera the time has its own layer and never stopped. TC-24 to TC-26 have the app shown throughout; no step moves.
  `zoomSdk.test.js` ("the count-up on a Timer Only card after the app was hidden and shown again") covers the next second, a
  colour still on its way, a paused speech, a card the eraser took off, and Zoom's prompt answered in time or not.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): in Timer Only, a card
  Zoom leaves up after the eraser keeps its running time. `zoomSdk.js` used to forget the card at the press, and the time
  is drawn on the card it remembers. TC-25 is new. `zoomSdk.test.js` ("the count-up on a Timer Only card after the
  eraser's prompt") covers Don't Allow, Allow, no answer within 10 seconds, a colour due during the prompt or on its way
  at the press, FINISH meanwhile, the time hidden, and another mode pressed meanwhile.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): `zoomSdk.js` now
  recognises Don't Allow when Zoom sends its code as the string "10017", which it does on Mac and Windows, and tells a
  prompt nobody answered within 10 seconds apart from a failure. "Nothing to remove" is the string "10195" and is read
  the same way: pressing the eraser with no card left showed the red message, and showed it again on every press. What
  the panel says changes: TC-22 has the messages. RESET shares them, and removing My background in Card Images has its own two (`OwnBackgroundPicker.test.jsx`). When a call runs and
  what it is given are unchanged. `zoomSdk.test.js` and `useLiveTimer.test.jsx` cover each answer.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): with `readout_lane` off, a colour
  that comes due while the eraser's prompt is open is no longer lost to the next second's count-up, and a mode pressed
  again while the prompt is open counts, so the last press wins. TC-22 and TC-23 are new. `zoomSdk.test.js` covers
  both for Allow, Don't Allow and no answer within 10 seconds, away to Timer Only and to the stage, FINISH meanwhile,
  and a slow card or count-up push, with `readout_lane` on and off.
- Reviewed against the card picked after the prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): a switch away from Timer + Camera, and
  leaving the stage, now ask for the card once the old mode is down, so a colour that came due while Zoom's prompt
  was open reaches the video, and FINISH, RESET or the eraser pressed meanwhile brings none back. TC-21 is new.
  `zoomSdk.test.js` and `useLiveTimer.test.jsx` cover Allow, Don't Allow, the stage and another tab, with
  `readout_lane` on and off.
- Reviewed against the count-up's own lane (`fix/266-readout-lane`, 2026-12-19, #266): `zoomSdk.js` sends the per-second count-up push to Zoom on a lane of its own, beside the card change, when the `readout_lane` flag is on. Off, nothing changes. Every foreground call takes turns on that lane; FINISH, RESET, the eraser, a mode switch and an own-background push wait for a count-up push already on its way, and no count-up push starts while one of them is pending. This changes when two SDK calls run, so it needs the real client: TC-16 (Mac) and TC-17 (Windows) are new, and TC-02 to TC-04 are the ones to rerun with the flag on. `zoomSdk.test.js` ("the readout's own lane (#266)") covers the ordering: the count-up during a held card push, the threshold second before the card, a card waiting behind a slow one, a removal waiting for a push on its way, no push during a removal, a declined removal, a mode switch mid-change, the band over a video background, and the flag off.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): measurement only. `zoomSdk.js` times FINISH, RESET and the eraser (`card_reset_applied`), how far the count-up on the video falls behind (`readout_lag_ms_*`), where each card image came from and how long it took (`image_*`), Zoom's background check and reads (`check_ms`, `bg_read_ms`, `snapshot_ms`), SDK call failures (`<call>_error`, `timeout` for the 10 s SDK limit) and the Zoom client version (`config()`'s `clientVersion`, also a session property from `main.jsx`); `TimerContext.jsx` and `useLiveTimer.js` pass which button asked. No SDK call changes what it is given, when it runs, or in what order, so nothing the client shows changes and no real run is needed. TC-03 and TC-04 gain PostHog evidence; no step moves. `zoomSdk.test.js` ("the timings behind the performance dashboard"), `TimerContext.test.jsx` (FINISH tags), `useLiveTimer.test.jsx` and `LiveTab.test.jsx` (RESET and the eraser) stand in.
- Reviewed against #241's Create these roles (`feat/241-create-roles`, 2026-12-15): `TimerContext.jsx`'s
  agenda import keeps a slot's length (`slotLength`) on a row with no role, and reads a paste
  through a role created under another name (`aliases`). A row's role, rules and the Live tab's
  refusal of a highlighted row (TC-13) are unchanged; nothing reaches the video differently. No
  step moves; not rerun. The new steps are [agenda-import](agenda-import.md) IM-16 to IM-19.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `useLiveTimer.js` now watches the club badge (the `pro` flag, the club and its logo) and, when it changes under a card already on the video, calls `repaintClubBadge` in `zoomSdk.js`, which waits for any push in flight and repaints only a stale badge: the filter frame in Timer Only, the foreground layer in Timer + Camera, never the background. No colour, count-up, resume or speaker step changes, and no step here uses a club, so no step moves; `useLiveTimer.test.jsx` and `zoomSdk.test.js` cover it. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Reviewed against the custom-card hold (`feat/pro-gating` c9adb3c, 2026-12-09): `useLiveTimer.js` also re-pushes the card when the load-time hold on a custom set ends (`customCardSetsPending`, at most 4 s). Only a device with a custom card set chosen sees a difference (Classic for about a second at load); no step here uses one, so no step moves. `cardImages.test.js` and club-card-sets CC-10 cover it.
- Reviewed against `fix/in-client-code-exchange` (2026-12-10): the `zoomSdk.js` change is the
  in-client authorize code only (`authorizedRedirectUri`, `deliver(code, redirectUri)`); nothing in
  the timer, the card push or FINISH/RESET. No step changes; not rerun.
- Reviewed (`feat/pro-list-club`, 2026-12-09): `useLiveTimer.js` now also tells the card subscribers when custom card
  sets lock or unlock with the plan (`customCardSetsLocked`), which re-pushes the card exactly
  as a pick does; no timing, colour or sound step moves. The locked card on real video is
  [club-card-sets](club-card-sets.md) CC-10. Not rerun for it.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `LiveTab.jsx` gains `data-tour` marks on the card images and Sounds buttons, and opens Card Images, Sounds or the timing rules when the Pro sheet's "Open" asks. Timing, colours, FINISH and RESET are untouched; no step moves.
- Reviewed against the new look's questions (`feat/new-look-feedback`, 2026-12-08):
  `TimerContext.jsx`'s FINISH also counts the speech towards the new look's question when design B
  is on screen (a local counter in `toastmaster_prompts`). What FINISH sends to Zoom, and when, is
  unchanged; no step moves.
- Reviewed against the guided tour (2026-12-07): `LiveTab.jsx` wraps the speaker fields, the
  timer and the START / RESET block in plain boxes marked `data-tour` and passes "Take the tour"
  to the display menu. Layout and behaviour are the same; no step moves. The tour is
  [guide](guide.md).
- START with an edit staged for a loaded row (#168): the speech is timed as the row stands and
  the edit stays staged ("Unsaved changes", Update and Undo still offered); Update mid-speech
  changes the row and the rules without restarting the clock. Unit tests:
  `useLiveTimer.speakerState.test.jsx`, web `LiveTab.speakerState.test.jsx`.
- The new look's speaker controls (#168): new-look NL-21. The web Live tab's: Playwright
  (`e2e/web.speaker-entry.spec.js`) and `apps/web/src/components/LiveTab.speakerEntry.test.jsx`;
  the Zoom client does not host it. The two Speaker options syncing to another device:
  `profileMerge.test.js` (both keys in `SYNCED_KEYS`).
- Meeting polls (#80): `LiveTab.jsx` passes the poll winners to the Stage, and `zoomSdk.js`
  gained three optional APIs (chat, invite, meeting context). Reviewed 2026-11-15: no step here
  changes; the winners panel and the APIs are in [meeting-polls](meeting-polls.md). Rerun pending.
- Colour accuracy on every camera/background setting.
- A second participant seeing the video (needs a second computer).
- Choosing the background you return to between speeches. Its picker lives only in Card
  Images (`OwnBackgroundPicker.jsx`); the mode menu's "My Background…" item was removed.
- Sounds, opened from the speaker icon beside Card Images (always shown, locked unless
  the `sounds` flag is on and the account is Pro). See [timer-sounds](timer-sounds.md).
- Agenda import, and the roles it assigns to imported lines (`importBulkSpeakers` in
  `TimerContext.jsx`). See [agenda-import](agenda-import.md). Reviewed against #91
  (2026-11-13): that PR changes only `importBulkSpeakers` here; no step above uses it.
  TC-01…TC-08, TC-10, TC-11 and TC-13 reran green on dev 905d8d1 the same day.
- A failed participant read at START (`timer_started` still sent, no `audience_size`). The
  Zoom client can't be made to fail it on demand; `LiveTab.test.jsx` covers it (#107 AC-5).
- A club card set arriving, changing or going away while the app is open. `LiveTab.jsx`
  re-pushes the current card then, and only then; a device with no club card set pushes
  exactly as above. See [club-card-sets](club-card-sets.md).
- A loaded agenda row whose role is removed (Edit Rules, or a club publish) while it is up:
  the Live tab lets go of the row with the same toast instead of moving it to the default
  role. A hand-picked role that leaves the list still moves to the default (TC-10's rule).
  Unit tests in both `LiveTab.test.jsx` files cover both; the client adds nothing.
- The web timer (`apps/web`) refuses the same rows from its suggestions and after FINISH.
  Unit tests in `apps/web/src/components/LiveTab.test.jsx`.
- The idle card's phase line ("Blue phase (ends at …)") following a Roles & timing rules
  edit made while nobody is speaking (2026-11-21; START already used the edited times).
  `TimerContext.test.jsx`, `LiveTab.test.jsx` and `e2e/zoom.timer-flow.spec.js` cover it; the
  client adds nothing.
- The Design B panel (`new_look`) reads the same shared speaker; its FINISH, RESET and rules
  line after a tab switch are [new-look](new-look.md) NL-22.
- The web timer (`apps/web`) still keeps the finished speaker in its shared state; not
  changed here.
- The club badge on the Full-Screen Timer stage. See [stage-club-badge](stage-club-badge.md).
  Reviewed against its fix (2026-11-16): `clubBadge.js` only moved the keep-on-the-frame
  clamp into the exported `badgeCentre`, with the same arithmetic, so the badge on the video
  is unchanged and no step here moves (`clubBadge.test.js` checks the canvas still draws at
  `badgeCentre`).
- Agenda import's one paste box and AI rows (#111, `TimerContext.jsx`): `importAgendaText`
  picks the format and calls the same `importBulkSpeakers` / `importEasySpeakSpeakers` as
  before, and `importAgendaItems` adds rows an AI read or an upload found. Reviewed: TC-13 and
  TC-14 now open Import Text without picking the "Simple Format" tab (reworded above); the rows
  they import, and everything the Live tab does with them, are unchanged. Not rerun for it. See
  [agenda-import](agenda-import.md).
- EasySpeak rows and the role list (`TimerContext.jsx` `importEasySpeakSpeakers`): an EasySpeak
  row now takes one of the user's roles or none, as a "Name (Role)" line does, and a row with
  none is stored with the agenda's wording and no rules where it used to carry Standard
  Speech's. `importAgendaText` hands on the count of rows that need a role. Reviewed: TC-13 and
  TC-14 type "Name (Role)" lines, which `importBulkSpeakers` adds as before; what the Live tab
  does with a row that needs a role (TC-13) does not depend on which import made it. No step
  here moves. Not rerun for it. See [agenda-import](agenda-import.md) IM-07 and IM-14.
- One reader for every pasted agenda (`TimerContext.jsx`, 2026-12-01): `importEasySpeakSpeakers`
  is gone; `importAgendaText` adds the rows `readAgendaText` finds, and `importBulkSpeakers`
  adds every line as a speaker. Reviewed: TC-13 and TC-14 type "Name (Role)" lines whose roles
  are the default roles' own names, which read as before, and the toast they check is worded as
  before. No step here moves. Not rerun for it. See [agenda-import](agenda-import.md).
- `importAgendaItems` after the code review of #111 (9a7dd3a, `TimerContext.jsx`): a row an AI
  read or an upload gave no role is stored with an empty role when its wording happens to be
  one of the user's roles, so it asks for a role instead of passing for that one with no rules.
  Reviewed: only rows from the Worker's reader go through it. TC-13 and TC-14 type "Name
  (Role)" lines, which `importBulkSpeakers` adds as before, and what the Live tab does with a
  row that needs a role (TC-13) is the same code. No step moves. Not rerun for it.
- `openExternalUrl` (2026-12-07): a www.toastmusters.com link now reaches `zoomSdk.openUrl` on the
  apex host (`zoomOpenableUrl`), since Zoom's allow list names only toastmusters.com. Reviewed:
  no step here opens an external link. [new-look](new-look.md) NL-11 and NL-23 prove it, with
  `e2e/zoom.external-links.spec.js`. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`; `timer_started` sends how many speakers were timed instead (`speaker_named`, `speakers_timed`), counted on
  the device. Nothing on screen and no SDK call changes; only the PostHog evidence of TC-11, TC-13 and TC-15 moves.
  `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. No call this spec drives changes, so no step moves. [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.

### TC-20 · auto · Built-in cards go as pixels on a computer (#266)
Numbered past TC-16…TC-19, which open branches use.
Do: Timer + Camera, camera on, a built-in card set,
any short role. Start, and let it run through green, yellow and red; Finish. Then once more. On
Windows too (machine B) where it is available: that is where it matters.
Expect:
- Each card fills the video exactly as before, a little softer; the logo and the colour's name are
  easy to read. The count-up keeps its place and size.
- The whole card changes within about a second of the count-up reaching the threshold.
- Finish returns the video to the blue card with no count-up, as in TC-04.
- Zoom's folder of saved backgrounds gains at most four card pictures on the first speech, 640x360
  (921,654 bytes) each, and none on the second.
Evidence: a screenshot at each colour; the debug log shows `Loaded ImageData: 640x360` before each
`setVirtualBackground`; `card_color_applied` in PostHog has
`pipeline: background_imagedata`; the folder's listing before and after.
Phones and tablets keep the address (`background_fileurl`): on them this step only checks that the cards
still change.
Run 2026-12-22 (feat/card-pixels 0ec4e1d, then behind the flag `card_pixels`, dev 0b897ea2, Zoom 7.2.5 for Windows, machine B in its own meeting,
Table Topics Speech 1:00/1:30/2:00): passed on Windows. The video showed green, yellow and red 100, 67 and
100 ms after the app's panel. The first speech added four card files of 921,654 bytes; a second speech to 1:46
and red from the Preview row added none.
Same day on the Mac (same app code, dev 430595f5, Zoom 7.2.5, ChairToast1 0:30/0:45/1:00): passed. Two full
speeches; the video changed 0 to 100 ms before the app's own panel, whose colour fades in. `total_ms` 87 to 168.
Three new card files of 921,654 bytes on the first speech (this Mac's blue is a custom card, already saved),
none on the second. On both, Finish left the blue card with no count-up.
Log: test-runs/2026-12-22-card-pixels/run.md.
Same day, the final version with no flag (39df265, dev 816ed988, Windows, Table Topics Speech): passed. The video
changed 68, -34 and 34 ms after the panel, `total_ms` 165 to 212, `background_imagedata`, no new card files. A run
that had loaded an older build by mistake, sending by address, took 800, 800 and 833 ms. The final version was not
run on the Mac, a phone or a tablet. Log: test-runs/2026-12-22-card-pixels-bench/run.md.

### TC-21 · auto · A mode switch shows the colour due once Zoom's prompt is answered
Numbered past TC-18 and TC-19, which an open branch uses.
Timer + Camera, camera on, count-up shown, a role with green, yellow and red at 0:30/0:45/1:00 (or Table Topics
1:00/1:30/2:00, with the times below moved to match).
Do:
1. Start. At about 0:26, Display mode → Timer Only. Leave Zoom's "reset your virtual background" prompt open
   until the panel has been green for a few seconds (about 0:33), then press Don't Allow. Let it run past yellow,
   press Finish and answer Zoom's prompts. Answer within 10 seconds of the switch: after that the SDK gives up on
   the call and the app shows the card due with the prompt still open. If Zoom first asks to access the saved
   backgrounds (seen on Windows), press Don't Allow at once.
2. Display mode → Timer + Camera. The same again, but press Allow.
3. Display mode → Timer + Camera. Start, and at about 0:10 Display mode → Timer Only. With the prompt open, press
   Finish, then answer every prompt. The first click in the panel only focuses it while the prompt is open, so
   check that the panel went back to 00:00 (`click.sh --activate`; on Windows one click was enough). Switching at
   about 0:32, once the video is green, is the harder check: the green card must not come back.
Expect:
- 1 and 2: within about a second of the answer the video shows the green card with one live time, not the blue one
  that was up at the press. Yellow follows at its threshold. No second, frozen time stays on the video.
- Not answered within 10 seconds: the due card goes up behind the open prompt, and a late answer changes nothing.
- 3: no colour card with a time comes back. With "Show my own background" off the video goes to the blue card with
  no time; with it on, to the organizer's own video.
Evidence: screenshots before the press, with the prompt open (panel green, video still blue), and after the answer.
PostHog `card_color_applied` for the speech of steps 1 and 2 has `status: green`, `overlay_mode: card` and
`busy_with: removal`; its `total_ms` includes the wait for the answer. None was sent before the fix (2026-12-23).
Last run (2026-12-23, dev db71c75, partial: this step, and TC-02 to TC-04 with the lane off), Zoom for Mac and Zoom
for Windows: all three parts pass on both with `readout_lane` off, as production has it, and on. The green card and
a live time were on the video in the first or second screenshot after either answer, and yellow followed on time in
the speeches that ran that far. FINISH left the blue card without a time, also when the video was green at the switch.
- Windows: answered 6 seconds after the switch in parts 1 and 2, so the answer brought the card. In one more speech
  the prompt stayed open past 10 seconds: the green card came up behind it, and Allow at 0:34 changed nothing.
- Mac: with the lane off, parts 1 and 2 were answered about 10 seconds after the switch, so that run does not show
  whether the answer or the SDK's limit brought the card. With the lane on it was the answer. After Allow the
  organizer's own camera shows for a moment before the card.
Not run: "Show my own background" on, RESET, the full-screen stage. Logs:
test-runs/2026-12-23-mode-switch-prompt/run.md and test-runs/2026-12-23-mode-switch-prompt-windows/run.md.

### TC-22 · auto · A colour that comes due while the eraser's prompt is open
What the eraser promises: the card that was up comes off, or stays if the organizer refuses, and the next colour to
come due shows either way. It does not wait for the colour after that.
Timer + Camera, camera on, count-up shown, a role with green, yellow and red at 0:30/0:45/1:00.
Do:
1. Start. At about 0:25 press the eraser (Clear Background). Leave Zoom's "reset your virtual background" prompt
   open until the panel is green (0:30), then press Don't Allow within 10 seconds of the press. Let it run past
   yellow, then Finish.
2. The same again, but press Allow.
3. The same again, but do not answer. The SDK gives up on the call 10 seconds after the press and the app goes on
   with the prompt still open. Let it run to about 0:40, then press Allow.
4. Start, press the eraser at about 0:10 and Allow at once.
Expect:
- 1 and 2: within about a second of the answer the video shows the green card with one live time. Yellow follows at
  its threshold. After Allow the organizer's own video may show for a moment first.
- 3: the green card goes up at about 0:35, behind the open prompt. The late Allow then takes it off, since it is a
  background too: the organizer's own video with the live time on it, until yellow comes due. The SDK has already
  failed the call by then, so the app is not told.
- 4: the video stays clear until green comes due at 0:30.
- What the panel says, once per press. 1, right after the answer, in blue: "Zoom needs your confirmation to remove the
  background — nothing was changed." 2 and 4, in green: "Cleared the timer from your video." 3, about 10 seconds after
  the press, in blue: "Zoom is still waiting for your answer. Choose Allow in its prompt to clear your video." The late
  Allow adds no message. Never the red "Zoom would not clear your video".
Evidence: screenshots with the prompt open (panel green, video still blue) and within 5 seconds of the answer, with the
message. PostHog `card_color_applied` for each speech has `status: green`, `overlay_mode: camera`; in 1 to 3 also
`busy_with: removal`. `card_reset_applied` has `bg_error: 10017` in 1 and `timeout` in 3.
Last run (2026-12-23, dev 30fb4a4, partial: this step and TC-23), Zoom for Mac: all four parts pass with `readout_lane`
off, as production has it, and on. In 1 and 2 the eraser was pressed at 0:25 and the prompt answered at 0:32; the green
card with a live time was in the first screenshot after it, at 0:33. PostHog has the card up 0.07 to 0.3 seconds after
the prompt was out of the way. After Don't Allow the panel says "Zoom would not clear your video" instead of "Zoom needs
your confirmation": older than this step, and not part of it.
Not run: Zoom for Windows, Timer Only, RESET, "Show my own background" on. Log:
test-runs/2026-12-23-overlay-prompt-gaps/run.md.
Last run of the messages (2026-12-23, dev 696de62, partial: this step), Zoom for Mac, `readout_lane` off: all four parts
pass, each with its message; `bg_error` is `10017` in 1 and `timeout` in 3. Zoom for Windows asks to delete the video
filter instead: Don't Allow in Timer Only gives the first message (dev 696de62 and 5236792; `filter_error: 10017`, sent
by Zoom as a string), and a prompt left open after a mode switch gave the "still waiting" one (696de62). Seen there:
refused while blue, the time on the video stood still until the next colour (fixed since, TC-25). Not run: RESET's message ("Show my own background" is off on the Mac), and Windows' own prompt to
reset the background, which that PC does not raise: its own background is the blue card.
Log: test-runs/2026-12-23-eraser-refusal-message/run.md.

### TC-23 · auto · A display mode pressed away and back while Zoom's prompt is open
Timer + Camera, camera on, count-up shown, a role with green, yellow and red at 0:30/0:45/1:00. With the prompt open
the first click in the panel may only focus it, so check that the mode menu really opened and that the panel says
Timer + Camera again before answering.
Do:
1. Start. At about 0:24, Display mode → Timer Only. With Zoom's prompt open, Display mode → Timer + Camera. Once the
   panel is green, press Don't Allow, within 10 seconds of the first press. Let it run past yellow, then Finish.
2. The same again, but press Allow.
3. The same again by way of the full-screen stage: Display mode → Full-Screen Timer, close it with its X, which goes to
   Timer Only, then Display mode → Timer + Camera, and Allow. Click the X once: a second click lands on the tab behind.
Expect:
- The panel and the video agree: Timer + Camera, the organizer's face in front of the green card, with one live time,
  within about a second of the answer. Never the full Timer Only card, not even for a moment.
- Yellow follows at its threshold, in Timer + Camera. Only one prompt is shown.
Evidence: screenshots with the prompt open and the panel back on Timer + Camera, and after the answer. PostHog
`card_color_applied` for green and yellow has `overlay_mode: camera`.
Last run (2026-12-23, dev 30fb4a4, partial: this step and TC-22), Zoom for Mac: all three parts pass with
`readout_lane` off, as production has it, and on. Away at 0:24, back at 0:28 (0:29 by way of the stage), answered at
0:32: the green card with a live time was in the first screenshot after the answer, and yellow followed at 0:45, all in
Timer + Camera with one prompt. In parts 1 and 2 with the lane off nobody was in front of the camera, so there PostHog
(`overlay_mode: camera`) shows the mode, not the screenshots.
Not run: Zoom for Windows, no answer within 10 seconds. Log: test-runs/2026-12-23-overlay-prompt-gaps/run.md.

### TC-24 · auto · The eraser when Zoom has nothing left to take off
Zoom took the card off without telling the app: a late Allow, or the organizer turned it off in Zoom's own settings.
Zoom for Windows or for Mac, Timer Only, camera on.
Do:
1. Start and press the eraser. Leave Zoom's "delete your video filter" prompt open for more than 10 seconds, then press
   Allow. Finish, and do not start again.
2. Press the eraser. Then press it once more.
Expect:
- 1: "Zoom is still waiting for your answer. Choose Allow in its prompt to clear your video."
- 2: no prompt, and "Cleared the timer from your video." both times. Never the red "Zoom would not clear your video".
Evidence: screenshots within 3 seconds of each press. PostHog `card_reset_applied` has `filter_error: 10195` for the first
press in 2 and none for the second.
Last run (2026-12-23), Zoom for Windows: red on every press on dev 696de62; on 5236792 the first press passes. The stale
card came from a mode switch whose prompt was allowed late, not from part 1 as written. Log:
test-runs/2026-12-23-eraser-refusal-message/run.md.
Last run (2026-12-23, dev 254a5ee, partial: TC-24 to TC-26), Zoom for Mac, `readout_lane` off: both parts pass, with no speech
started in part 1. PostHog has `filter_error: timeout` for part 1 and `10195` for the first press in 2.
Log: test-runs/2026-12-23-mac-timer-only/run.md.

### TC-25 · auto · The time on the video goes on after Don't Allow in Timer Only
Zoom asks before the app deletes its own video filter, on Windows and on the Mac. Refused, the card stays, and so must its
running time. Timer Only, camera on, count-up shown. Steps 1 to 3 need a role whose green is at least 30 seconds
away; step 4 needs green, yellow and red at 0:30/0:45/1:00.
Do:
1. Start. At about 0:03 press the eraser (Clear Background). At about 0:06 press Don't Allow on Zoom's "delete your video
   filter" prompt. Let it run 10 seconds, then Finish.
2. Start, press the eraser and Allow at once. Let it run 5 seconds, then Finish.
3. Start and press the eraser. Do not answer for more than 10 seconds, then press Allow. Let it run 5 seconds, then Finish.
4. Start. At about 0:26 press the eraser, and Don't Allow at 0:32. Let it run past yellow, then Finish.
Expect:
- 1: behind the open prompt the time on the video stands still. Within about a second of Don't Allow it is the panel's
  time again, and it keeps up with the panel, on the same blue card, with one time on the video.
- 2 and 3: the card comes off, and neither it nor its time comes back before the next colour. In 3 the time stands still
  for as long as the prompt is open: one drawn meanwhile would put the card back after the late Allow.
- 4: the green card with a live time right after the answer. The blue card does not come back. Yellow follows on time.
Evidence: screenshots with the panel and the video in one picture: with the prompt open, within 2 seconds of the answer, and
later. The calls to Zoom, if the DevTools port is up: `setVideoFilter` once a second after the refusal, none after an Allow.
Last run (2026-12-23, dev 7b94be2, partial: this step), Zoom for Windows, `readout_lane` off: all four parts pass. In 1 the card was
drawn again 25 ms after the refusal, and the video read 00:07, 00:11 and 00:16 with the panel.
Log: test-runs/2026-12-23-video-time-freeze/run.md.
Last run (2026-12-23, dev 254a5ee, partial: TC-24 to TC-26), Zoom for Mac, `readout_lane` off: all four parts pass. Zoom for Mac
raises the same "delete your video filter" prompt. In 1 the video read 00:03 behind the prompt, then 00:07, 00:11 and 00:16
with the panel. In 4 green was up with 00:33 in the first screenshot after the answer; PostHog has it 0.1 s after the refusal.
Log: test-runs/2026-12-23-mac-timer-only/run.md.

### TC-26 · auto · A slow colour change stays, in Timer Only
Each second the time is drawn on the card again. With a client that takes longer than that to answer, the redraw must not
bring the old colour back, or take the place of a new colour that is waiting.
Timer Only, camera on, count-up shown, a role with green, yellow and red at 0:30/0:45/1:00. A computer answers in about
0.1 s, so hold Zoom's answers back in the app's page (DevTools port): in a wrapper around `zoomSdk.native2js`, pass the
answer to `setVideoFilter` on 2.5 seconds late.
Do:
1. Start. From about 0:25 hold the answers back. Let it run to 0:52, then stop holding them back and Finish.
Expect:
- 1: the video turns green within about 3 seconds of 0:30 and yellow within about 3 seconds of 0:45, and stays so: no blue
  after green, no green after yellow. The time on the video runs behind the panel by a few seconds at most, and catches up
  once the answers are no longer held back.
- 1: FINISH leaves the blue card with no time on it.
Evidence: screenshots with the panel and the video in one picture, one every 3 seconds from 0:28 to 0:52, and the calls to
Zoom.
Last run (2026-12-23, dev 87d745b, partial: this step), Zoom for Windows, `readout_lane` off: pass. Green was on the video at
0:34 and yellow at 0:49, each until the next colour, the time caught up at 0:57, and FINISH left blue. At normal speed green
was up at 0:30. The same script without the fix (dev 56aa87b): blue from 0:30 to FINISH, through green and yellow, also after
the answers came at normal speed again.
Log: test-runs/2026-12-23-old-colour-back/run.md.
Last run (2026-12-23, dev 254a5ee, partial: TC-24 to TC-26), Zoom for Mac, `readout_lane` off, at normal speed only: green at
0:30, yellow at 0:45 and red at 1:00, the time on the video equal to the panel's in every screenshot, and FINISH left blue with
no time. Not run: this step as written, with the answers held back. Zoom for Mac has no DevTools port, and its webview
inspector needs a Zoom preference changed and a restart.
Log: test-runs/2026-12-23-mac-timer-only/run.md.

### TC-27 · auto · The time on the video goes on after the app was hidden and shown again, in Timer Only
Timer Only, camera on, count-up shown. Steps 1 to 4 need a role whose green is at least 30 seconds away; step 5 needs green
at 0:30. "Hide" is pressing Chat in Zoom's toolbar, which puts the chat over the app, and "show" is pressing Apps there. Both
work with Zoom's prompt open. Start with no virtual background behind the card, or the eraser asks twice in steps 2 to 4.
Do:
1. Start. At about 0:05 hide the app, and show it at about 0:10. Let it run 10 seconds, then Finish.
2. Start, press the eraser (Clear Background) and Allow at once. Hide and show the app. Let it run 5 seconds, then Finish.
3. Start and press the eraser. With Zoom's prompt open, hide and show the app. Leave the prompt for more than 10 seconds in
   all, press Allow, and hide and show the app again. Let it run 5 seconds, then Finish.
4. Start and press the eraser. With the prompt open, hide and show the app, then press Don't Allow within 10 seconds of the
   eraser. Let it run 5 seconds, then Finish.
5. Start. Hide the app at about 0:20, show it at about 0:25, and let it run past 0:33, then Finish.
Expect:
- 1: after the show the time on the video is the panel's again within about a second, and it keeps up with the panel.
- 2 and 3: the card comes off, and neither it nor its time comes back before the next colour, however often the app is hidden
  and shown.
- 4: the time stands still while the prompt is open, and is the panel's again within about a second of Don't Allow.
- 5: green goes up at 0:30 with a live time.
Evidence: screenshots with the panel and the video in one picture: before the hide, 2 and 6 seconds after the show.
Last run (2026-12-24, dev c182522, partial: this step), Zoom for Mac, `readout_lane` off: all five parts pass. In 1 the video
read 00:11, 00:13, 00:17 and 00:21 with the panel. In 3 Allow came 13 seconds after the eraser, and nothing was back at 0:27.
In 4 the video read 00:10, 00:12 and 00:16 with the panel. In 5 green was up at 00:30. The same step 1 without the fix (dev
5b0e8c8), twice: the video stayed at 00:06 and at 00:05 until green. Timer + Camera, hidden and shown the same way, keeps up too.
While the chat covers the app, Zoom for Mac holds the app still: the time stops, and a colour that comes due waits until the app
is shown again, in both modes (yellow due at 0:45 was not up at 0:50, green due at 0:30 not at 0:36; both were right within 2
seconds of the show). That fix does not change it; TC-28 does. Not run on Windows: the PC did not answer.
Log: test-runs/2026-12-23-app-hidden-time/run.md.

### TC-28 · auto · Colours and time go on while Zoom covers the app
The timer must reach the video with Zoom's Chat or Participants over the app. A role with green, yellow and red at
0:30/0:45/1:00, camera on, count-up shown. "Cover" is pressing Chat in Zoom's toolbar, "show" is pressing Apps there.
Do:
1. Timer Only. Start. Cover the app at about 0:20 and leave it covered to about 1:10. Show it, then Finish.
2. The same in Timer + Camera.
3. In both modes: start, cover the app at once and leave it covered for 6 minutes, with a role whose green, yellow and red
   are at 5:00, 5:20 and 5:40 (Edit timing rules, a custom role). Show it, then Finish.
4. Timer Only. Start, cover the app with Participants instead, and let it run past 0:33. Show it, then Finish.
Expect:
- 1, 2 and 4: green, yellow and red are on the video within a second of their time, each until the next, and the time on the
  video goes on every second, all with the app covered. Nothing jumps when the app is shown.
- 3: the same after 5 minutes covered. Chromium, which Zoom for Windows uses, holds a hidden page's own timers back to one a
  minute from then on, so run this part on Windows above all.
Evidence: screenshots of the video with the chat over the app, one just before and one 2 seconds after each colour is due.
Last run (2026-12-24, dev 5d6ec77, partial: parts 1 and 2), Zoom for Mac, `readout_lane` off, with the chat over the app from
0:05 to 1:04: both pass. In Timer + Camera green, yellow and red were up with 00:31, 00:46 and 01:00 on the video, in Timer Only
with 00:30, 00:45 and 01:00, there with Zoom's "reset your virtual background" question open all along. Not run: part 3 (a page
covered for 6.5 minutes kept its timers at full speed, measured the same day without a speech), part 4, and Windows.
Log: test-runs/2026-12-24-app-covered/run.md.
