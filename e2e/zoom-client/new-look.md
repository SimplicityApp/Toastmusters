---
id: new-look
title: Design B, the redesigned panel (new_look)
status: stale
covers:
  - apps/zoom-app/src/b
  - apps/zoom-app/src/App.jsx
  - apps/zoom-app/src/hooks/useNewLook.js
  - apps/zoom-app/src/components/OldLookNote.jsx
  - apps/zoom-app/src/components/OldLookBanner.jsx
  - apps/zoom-app/src/components/OverlayModeMenu.jsx
  - apps/zoom-app/src/components/GuideTour.jsx
  - apps/zoom-app/src/components/guideSteps.js
  - apps/zoom-app/src/components/VideoPreviewLayer.jsx
  - apps/zoom-app/src/hooks/useRulesEditor.js
  - apps/zoom-app/src/components/TimerStage.jsx
  - apps/zoom-app/src/components/StageSpeakerPicker.jsx
  - packages/shared/speakerEntry.js
  - packages/ui/SpeakerEntry.jsx
  - apps/zoom-app/src/components/ProLaunchModal.jsx
  - apps/zoom-app/src/components/ClubSurveyModal.jsx
  - apps/zoom-app/src/components/UpgradeModal.jsx
  - apps/zoom-app/src/components/Footer.jsx
  - packages/shared/appLinks.js
  - packages/shared/copyText.js
  - apps/zoom-app/src/components/NewLookFeedbackModal.jsx
  - apps/zoom-app/src/components/NewLookRevertModal.jsx
automated:
  - e2e/zoom.new-look.spec.js
  - apps/zoom-app/src/hooks/useLiveTimer.test.jsx
  - apps/zoom-app/src/b/NewLookShell.test.jsx
  - apps/zoom-app/src/b/TimerCard.test.jsx
  - apps/zoom-app/src/b/TopBar.test.jsx
  - apps/zoom-app/src/b/Sheet.test.jsx
  - apps/zoom-app/src/b/AgendaReport.test.jsx
  - apps/zoom-app/src/components/LiveTab.customTimes.test.jsx
  - apps/zoom-app/src/b/Phase3.test.jsx
  - apps/zoom-app/src/hooks/useNewLook.test.js
  - e2e/zoom.new-look.speakers.spec.js
  - apps/zoom-app/src/b/TimerTab.speakerEntry.test.jsx
  - e2e/zoom.copy.spec.js
  - packages/shared/__tests__/copyText.test.js
  - apps/zoom-app/src/components/Footer.test.jsx
  - e2e/zoom.external-links.spec.js
  - e2e/zoom.new-look.banner.spec.js
  - apps/zoom-app/src/b/NewLookBanner.test.jsx
  - apps/zoom-app/src/components/GuideTour.test.jsx
  - e2e/zoom.new-look.try.spec.js
  - apps/zoom-app/src/components/OldLookBanner.test.jsx
  - e2e/zoom.new-look.feedback.spec.js
  - apps/zoom-app/src/components/NewLookFeedbackModal.test.jsx
  - apps/zoom-app/src/components/PeriodicPrompts.test.jsx
  - apps/zoom-app/src/App.guide.test.jsx
  - apps/zoom-app/src/components/OldLookNote.test.jsx
  - apps/zoom-app/src/components/OverlayModeMenu.test.jsx
  - apps/zoom-app/src/b/RulesSheet.test.jsx
  - e2e/zoom.roles-bulk-edit.spec.js
needs:
  - dev deployed
  - camera on, in a meeting
  - FLAGS_FORCE "1,pro=0" on dev (`new_look` on, `pro` off, the mix production will launch with); "1" for NL-09's second half and NL-10
  - the device on design B: until January 30 today's panel is the default even with `new_look` on, so press "Try the new look" first (NL-27), or set `localStorage.toastmaster_new_look_choice` to "new" and Refresh app
  - the test device in a club with Pro for NL-10 (it is: Claude Test Club)
  - for NL-11 and NL-23, `toastmusters.com` (no `www.`) on the dev app's Domain Allow List, as on production
  - for NL-27, NL-28 and NL-33, remove `toastmaster_new_look_choice` and `toastmaster_new_look_try_closed` first; NL-27 ends on FLAGS_FORCE "1,new_look=0,pro=0", restore "1,pro=0" after
verified_at: never
verified_on: never
---

# Design B, the redesigned panel (new_look)

## Purpose
Plan 13 redraws the whole Zoom panel behind the `new_look` flag: one timer card whose
colour is the meeting's, a 16:9 preview with the count-up chip and club badge to drag, a
"Look & sound" section of sheets, the ⋯ menu, and (since #160) the same three-column footer as
the classic look: Feedback, the Pro slot, Buy me a coffee. The plain-browser e2e proves the
layout; this proves what only the real client shows: that the card's buttons still drive
the colour on the organizer's real video, that a drag on the 16:9 preview lands where the
preview says, that each sheet's setting reaches the video, and that the panel fits Zoom's
own width.

## Steps

### NL-01 · auto · The new look appears, fits, and has the three-column footer
Do: deploy dev with FLAGS_FORCE "1,pro=0", open Toastmasters Timer from Apps. Look at the panel at
Zoom's default width, then drag the panel narrower (about 360 px) and back.
Expect: one top row: Agenda / Timer / Report (and Poll, since `polls` is on here: #80) and ⋯,
with no Pro chip (#160: it moved to the footer) and nothing wrapping. The Timer tab shows the
blue card with "Who's speaking?", the role, the rules line,
the preview with 00:00 and "Ready · green at …" in its middle, the four swatches, Start and Reset, then the four
"Look & sound" rows. At the bottom, always visible, a footer of three equal columns, each an
icon above its label, left to right: "Feedback", a grey "Pro coming soon" with a lock, and
"Buy me a coffee". At both widths every label shows in full on one line. No horizontal
scrollbar; Start is visible without scrolling. The one-time hint beside the chip ("Drag me to
move. Point at me to resize or hide.") wraps inside the panel.
Evidence: screenshot at each width; `localStorage.toastmaster_new_look_last` is "1".

### NL-02 · auto · The card drives the colour on real video
Do: open "Who's speaking?", type `NL Test` (with nobody loaded the name labels the timer; since
#168 Enter adds nobody to the agenda). Pick Short Roles in the role list. Start, and let it run
past 1:00. Finish.
Expect: the card and the video turn green at 0:30, yellow at 0:45, red at 1:00; the status
line follows ("Green · yellow at 0:45", …, "Red phase"). After Finish the card is blue and
empty again, and the Report tab lists NL Test.
Evidence: screenshots at each colour; `toastmaster_reports` holds NL Test.

### NL-03 · auto · A chip drag lands on the video where the preview shows it
Do: with a swatch held (Preview green), drag the count-up chip to the bottom right of the
preview and release.
Expect: the count-up on the video moves to the bottom right. The push happens once, on
release.
Evidence: one `setVirtualBackground` / filter push in the debug log for the drag;
`toastmaster_overlay_time_readout` holds x > 0.7, y > 0.7.

### NL-04 · auto · The chip's controls show on hover only
Do: move the pointer away from the preview, then onto the chip. From the default size press + until it
is off, then − once, then the eye. Show it again, drag the chip to the right of the preview, onto the status line under the clock, and press + there.
Then drag it past the preview's right edge and release outside the preview.
Expect: − / + / eye are hidden until the pointer is on the chip. + makes the count-up on the
video larger; after three presses it is at its largest, inside the frame, and + is dimmed and off (#335).
− makes it smaller again; the eye hides it from the video (the chip dims). Over the status line the buttons
still take clicks (the status line under the clock does not cover them, and its text does not
show through them) and all three stay inside the panel, to the chip's left. Released outside,
the drag ends and the chip stays inside the preview, where the video draws the count-up.
Evidence: screenshots before and after hover; readout scale and visibility in
`toastmaster_overlay_time_readout`.

### NL-05 · auto · On your video: each mode from its sheet
Do: open "On your video". Pick Timer only; then reopen and pick Camera + timer; then
Full-screen timer, and close the stage with its ×.
Expect: Timer only shows the toast "Timer only: the colour replaces your camera until you
clear it." and the colour replaces the camera; Camera + timer puts the camera back over the
colour; Full-screen timer covers the panel with the stage. The row's note follows the mode.
Evidence: screenshots; `toastmaster_overlay_mode`.

### NL-06 · auto · Clear the timer from the video, from the sheet and from ⋯
Do: hold a swatch so the colour is on the video. "On your video" → Clear from my video.
Hold the swatch again, switch to the Report tab, ⋯ → Clear the timer from my video.
Expect: both times the colour leaves the video; the second also switches back to the Timer
tab. Zoom may ask to confirm in Camera + timer.
Evidence: screenshots; "Cleared the timer from your video." toast.

### NL-07 · auto · Cards: the card set reaches the video, and the sheet holds only cards
Do: open "Cards", pick Modern, close. Hold the green swatch.
Expect: the sheet lists the card sets and "Add your own", and no background picker. The
video shows the Modern green card; the row's note reads Modern.
Evidence: screenshot; `toastmaster_custom_card_images` names the active set.

### NL-08 · auto · Between speeches: timer card or my video
Do: open "Between speeches". With "Timer card" chosen, run and Finish a short speech; then
choose "My video" and run and Finish another.
Expect: with Timer card the blue card stays on the video after Finish; with My video the
timer comes off the video after Finish (Zoom may ask to allow it). The row's note reads
Timer card, then My video.
Evidence: screenshots after each Finish; `toastmaster_reveal_face_when_idle`.

### NL-09 · auto · Sounds: locked before the launch, open with Pro
Do: open "Sounds" with FLAGS_FORCE "1,pro=0". Then redeploy with "1" on the club Pro device
and open it again.
Expect: first the row shows PRO and the sheet says "Hold tight! Sounds are coming soon." with
the controls disabled; then the controls work and the row's note reads "Off" (or what is on:
"Chime on", "Voice on", "Chime + music", "Voice + music", "Music on").
Evidence: screenshots.

### NL-10 · auto · Club badge: hover controls and drag reach the video
Do: with FLAGS_FORCE "1" on the club device, point at the club badge on the preview, press +,
then drag it to the far bottom left, release near the panel's left edge (off the badge), and
move the pointer away; press reset.
Expect: − / + / eye / reset appear on hover only; the badge on the video grows, moves on
release, and returns to the club's position on reset. The drag ends even though that release
never reaches the app: moving away does not drag the badge again, and its buttons come back on
hover. On the preview the badge shows the club's whole name and stays inside the preview, at the
top right and at the far bottom left, where the video puts it.
Evidence: screenshots; `toastmaster_club_badge`.

### NL-11 · auto · The help items: ⋯ How-to videos, and the footer's Feedback menu
Do: ⋯ → How-to videos. Then in the footer press Feedback, press Escape; press Feedback again,
click on the timer card; press Feedback → Send feedback (close it); Feedback → Rate the app.
Expect: ⋯ lists Take the tour and How-to videos but no "Send feedback" or "Rate the app" (#160:
they moved into the footer; Take the tour is [guide](guide.md) GD-04). How-to videos opens toastmusters.com/tutorials in the browser, with no "Accessing
Untrusted Web Site" stop, and lands on www.toastmusters.com/tutorials (the apex 301s to www).
Feedback opens a small menu above it, inside the panel, with "Send feedback" and "Rate the app";
Escape and the click elsewhere each close it. Send feedback opens the feedback dialog in the
panel; Rate the app opens the Marketplace listing in the browser. A stop naming
www.toastmusters.com is a fail: Zoom's allow list matches a host exactly and names only
toastmusters.com, so the app must hand Zoom the apex. A stop naming toastmusters.com means the
dev app's list lacks the entry (see needs), not a pass.
Evidence: screenshots of the menu and the browser tabs; PostHog `feedback_button_clicked` and
`review_prompt_accepted` with `source: "footer"`.

### NL-12 · human · Video off
Do: turn the camera off in Zoom.
Expect: an amber "Your video is off" notice above the card with "Turn video on", Start
disabled, and the status line "Start works once your video is on". Turn video on brings the
camera back and enables Start.
Evidence: screenshots. Human: the camera toggle is the user's.

### NL-13 · auto · Agenda: paste, pick the missing role, time from the agenda
Do: Agenda tab → Paste your agenda (one text box, no format tabs, since #111); paste
`demo-agenda-easyspeak.txt`; Add. Then Paste, and in the same box:
`NL One (Short Roles)` and `NL Two (Table Topics)`; Add. Pick Table Topics
Speech on NL Two's red row. Tap NL One.
Expect: the counts match ("Found 9 speakers. 9 need a role: you pick it after import. 5 left
out: the timer does not time those roles." and "Add 9 speakers"; then "Found 2 speakers. 1
needs a role: you pick it after import." and "Add 2 speakers"). The nine rows of the first
paste are red in the agenda's words ("(2nd Speaker) is not one of your roles"): one reader
reads every layout since 2026-12-01, and it gives a row a role only by that role's own name;
see [agenda-import](agenda-import.md) IM-07. On a device that hides the built-ins, NL One is
red too ("(Short Roles) is not one of your roles") and the second line says "2 need a role".
NL Two is red with "(Table Topics) is not one of your roles" until a role is picked; tapping
NL One opens the Timer tab with NL One on the
card and "Up next: NL Two"; a Start there turns the video green at 0:30.
Evidence: screenshots; `toastmaster_agenda`.
Reviewed 2026-12-01 against the one reader: "NL Two (Table Topics Master)" would now be left
out (the timer does not time that role), so the line names "Table Topics"; the counts are
reworded. Not rerun, on the owner's call (2026-12-02): the change touches no Zoom client API,
and `e2e/zoom.new-look.spec.js` pastes the same texts in design B with the SDK mocked.

### NL-14 · auto · Report: rows, copy, clear
Do: finish two short speeches, one past red plus grace. Report tab → Copy report; Clear (cancel,
then confirm).
Expect: one row per speech with its colour dot, time and last colour, "OVER TIME" on the long
one and the grace note under the list; Copy report turns to "Copied", no "Copy the report"
sheet opens, and the clipboard holds the tab-separated report (header `Name Role Duration
Status Over time Comments`, one line per speech). Zoom refuses the app `navigator.clipboard`
(desktop 7.2.5 does), so the button copies the way Ctrl+C does (`packages/shared/copyText.js`).
Only if that is refused too does the sheet open, its text already selected for Ctrl+C / ⌘C.
Clear asks first and then empties the list.
Evidence: screenshots; `pbpaste` right after the copy (save the clipboard before, restore it
after); `toastmaster_reports`.

### NL-15 · auto · Report for a club with Pro: archive, history, share
Do: with FLAGS_FORCE "1" on the club device, finish a speech; Report tab → History, open the
newest meeting, back; End meeting & share with a name.
Expect: "Saved to Claude Test Club" above the list (or "waiting to upload" while offline);
History opens as a sheet listing meetings; the meeting opens with the club header; the share
sheet ends with "Meeting saved", the text with its link, and WhatsApp / Email / Copy image / Copy
link; the note says Clear only empties this device.
Evidence: screenshots; `POST /api/club/meetings/...` in the Worker log.

### NL-16 · auto · Roles & timing rules: edit, save, and the club's list
Do: ⋯ → Roles & timing rules; open Short Roles; set Green to 0:20; Save. Start a Short Roles
speech. On the club device (FLAGS_FORCE "1"), open the sheet again. Last, with Take a Break and
its Custom length on the Timer tab, press "seconds" in the sheet and close it without Save (#348).
Expect: rows show each role's three times; one row opens at a time; no role row shows below the
Reset all / Save footer; after Save the role list shows 0:20 · 0:45 · 1:00 and the video turns
green at 0:20. On the club device the strip reads "Using Claude Test Club's timings" with
"Use mine", or, once this device saved its own rules, "Using your own timings" with "Use Claude
Test Club's"; each button switches to the other and back without losing the device's rules. After
the last part the tab's own switch is on "seconds" and the break's length is in seconds; "min:sec"
there puts it back, and the sheet opens in min:sec.
Evidence: screenshots; `toastmaster_role_rules`.

### NL-17 · auto · The footer's Pro slot and ⋯ once Pro is released
Do: with FLAGS_FORCE "1" on a free device, look at the top row and the footer; press the footer's
Upgrade to Pro; close; ⋯.
Expect: no Pro chip in the top row (#160). The footer's middle column reads "Upgrade to Pro" in
blue with the red launch dot, Feedback on its left and Buy me a coffee on its right, all on one
line each; Upgrade opens as a sheet from the bottom edge with the PRO tag, the prices and the
club code field; ⋯ starts with "Your plan · Free · See Pro" and "Join my club with a code". On
the club Pro device the middle column reads "Pro" in amber; it opens the Pro sheet ("You're on
Pro through Claude Test Club", then "What's in your Pro" with an Open on each feature, Take the
Pro tour and See everything in Pro, the club as its first row; Manage billing only if the
account pays by subscription; no "Leave" for the club's owner), and ⋯ starts with "Your plan ·
Pro · Manage" with no "Join my club" row.
Evidence: screenshots.

### NL-18 · auto · The full-screen timer from its sheet
Do: "On your video" → Full-screen timer; press "Share to the meeting"; stop sharing; close the
stage.
Expect: the stage covers the panel with the card artwork; the share button reads "Share to the
meeting" and starts a Zoom share of the timer; closing returns to the panel in Timer only.
Evidence: screenshots; Zoom's share toolbar.

### NL-19 · auto · The club question as a sheet
Do: on a device that has not answered the club question, deploy dev built with
`VITE_ENABLE_DEBUG_PANEL=true` (it drops the prompts' time gates; design B has no debug panel of
its own), then FINISH speeches until the club question is due.
Expect: "Which club are you from?" rises as a sheet; Not now closes it; Don't ask me again
retires it.
Evidence: screenshots; `toastmaster_prompts`.

### NL-20 · auto · The banner on the new look
Do: on a device on design B that never closed it, open the app with FLAGS_FORCE "1,pro=0".
Expect: above the top row, a blue banner reads "The new look is in. A cleaner, more modern
timer, for everyone from January 30." with a "Learn more" button and a "Revert to old
look" link under it and an × at its right; no "New look:" or "Coming soon:" strip shows (see
announcement-banner AB-05). The × hides it, and it stays hidden after closing and reopening the
app.
Evidence: screenshot; PostHog `new_look_banner_shown`, then `new_look_banner_dismissed`;
`localStorage.toastmaster_new_look_banner_closed` is "1" after the ×.

### NL-21 · auto · On-the-spot speakers in the new look (#168)
Do: with FLAGS_FORCE "1,pro=0", import the same three rows as timer-core TC-14 (Ana, Jordan, Cole;
same substitutions). Agenda tab → "Put Jordan on the timer". Then, on the Timer tab:
1. Open the speaker chip's list. Read the status, then click "Add a speaker after Jordan", type
   "Dana", pick Table Topics Speech in the panel, click "Add Dana after Jordan".
2. Pick Ice Breaker on the card's role chip, open the speaker list, change the name to "Dani",
   press Return.
3. Press Start; at about 0:10 add "Eve" from the speaker list ("Add a speaker after Dani"); at
   about 0:15 add "Fay" the same way ("Add a speaker after Eve"); press Finish at about 0:20.
4. Open the speaker list, click "Switch to quick timing", type "Guest", click "Save Guest to the
   agenda". Click "Switch to quick timing" again, then "Back to agenda".
5. At the foot of the speaker list open "Speaker options", choose "at the end", then ⋯ → Refresh app
   and open it again.
Expect:
- 1: the chip carries the status ("On the agenda · 2 of 3"), and it is not a separate button; the
  list shows "Switch to quick timing" with its note and "Add a speaker after Jordan". The panel's
  role starts on Ice Breaker and the Add button names "as Table Topics Speech". After Add: Agenda
  order Ana, Jordan, Dana, Cole; the card shows Dana with "Green 1:00 · Yellow 1:30 · Red 2:00"; on
  real video the card turns green at 1:00.
- 2: right after picking Ice Breaker on the role chip, with the popover closed, the speaker chip
  shows an amber dot and its label (hover) ends "Unsaved changes"; the card's rules line still
  shows Dana's 1:00 · 1:30 · 2:00. Before Return, "Unsaved changes" and "Update Dana on the agenda"
  listing "name Dana → Dani · role → Ice Breaker"; the card's clock and colour do not change.
  After Return the Agenda tab shows Dani, Ice Breaker, in Dana's place.
- 3: the count-up and the colour on real video carry on untouched when Eve and Fay are added; Eve
  sits right after Dani and Fay right after Eve (the order added, and the list's opener names Eve
  before Fay goes in); Finish loads Eve.
- 4: "Not on the agenda" and "Back to agenda" naming "next: Eve"; Guest is saved right after Eve
  and loaded; Back to agenda loads the row let go of.
- 5: "Speaker options" starts collapsed; after the refresh it still shows "at the end".
Evidence: screenshots; page script: `toastmaster_agenda` after steps 1, 2, 3 and 4, and
`toastmaster_speaker_insert_position` = `end` after step 5. PostHog `speech_finished` for Dani.
Then: delete the rows added here.

### NL-22 · auto · Finish and Reset clear the speaker; the idle card follows a rules edit
Numbered NL-21 on this branch until the merge with #168, whose step took that number; the
2026-11-25 run log calls it NL-21.
Seen in the 2026-11-19 run: after Finish a tab switch put the speaker who had just finished back
on the card, and Start timed them again under their name. The idle card also kept a role's old
times after a rules edit, until Start.
Do: Timer tab, a short role. "Who's speaking?" → type `NL Spec`, Enter (with nothing loaded this
only labels the timer, #168). Start, about 5 s, Finish. Agenda tab, wait until it shows, then
Timer. Start, about 3 s, Finish. Then "Who's speaking?" → type `NL Reset`, click "Save NL Reset to
the agenda" (it adds and loads the row); Start, about 3 s, Stop, Reset; Report tab, wait until it
shows, then Timer. Last, ⋯ → Roles & timing rules, open the role in
use, set Green 10 s earlier, Save, and read the card before any Start; then set Green back.
Expect:
- After the first Finish the card reads "Who's speaking?" on the same role, and still does after
  the Agenda/Timer switch.
- The Report has one `NL Spec` row, then a row with no name. No second `NL Spec`.
- After Reset, and after the Report/Timer switch, the card reads "Who's speaking?".
- After Reset the Agenda tab shows `NL Reset` neither current nor done.
- After Save the card's rules line shows the new green time at once, not the old one.
Evidence: screenshots of the card after each switch, of the Report, and of the rules line
before and after Save.
Then: delete `NL Reset` (and `NL Spec`, if an older build added it) from the agenda; leave the
Report rows unless it was empty before.
Run 2026-11-25 (fix/finish-clears-speaker 0088e3a, dev 2a7f6ad7 with FLAGS_FORCE "1,pro=0", role
ChairToast1): NL-22 passed. Finish and Reset left "Who's speaking?" across the Agenda/Timer and
Report/Timer switches; Report: `NL Spec` 00:10, then Unnamed. After Reset, `NL Reset` showed as
"Up next", neither current nor done. A Green 30→20 Save moved the idle rules line to 0:20 at once.
Log: test-runs/2026-11-25-finish-clears-speaker-2/run.md.
2026-11-27: merged with `dev` (#168). Enter no longer adds a name with nothing loaded, so `NL Reset`
goes on the agenda through "Save NL Reset to the agenda". Not rerun on the merge.

### NL-23 · auto · Buy me a coffee opens the patron page (#160)
Numbered NL-22 on this branch until the merge with `dev` (#170), whose step took that number;
never run under either number.
Do: with FLAGS_FORCE "1,pro=0", press the footer's "Buy me a coffee". Then redeploy with "1" and
press it again on the club Pro device.
Expect: each time the browser opens toastmusters.com/coffee and lands on
buymeacoffee.com/shuhao (the apex 301s to www.toastmusters.com/coffee, which the Worker 302s on),
with no "Accessing Untrusted Web Site" stop. Nothing in the panel changes: no dialog, nothing
unlocked, the plan unchanged. As in NL-11, a stop naming www.toastmusters.com is a fail, and a stop
naming toastmusters.com means the dev app's allow list lacks the entry.
If the browser does not open at all, a toast names buymeacoffee.com/shuhao.
Evidence: screenshots of the browser tab; PostHog `cta_clicked` with `cta: "patron"`,
`location: "zoom-footer"`, `look: "new"`.

Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally; FLAGS_FORCE "1,pro=0", then
"1" for NL-09's second half, NL-10, NL-15, NL-16's club half and NL-17): NL-01–NL-03, NL-05–NL-11,
NL-13–NL-18 and NL-20 passed. ❌ NL-04 at the bottom right: the status line under the clock
(`opacity-95`, its own stacking context) covered − / +, and the eye hung outside the panel near
the right edge; NL-01's hint ran off the panel; NL-16's footer left a strip where rows showed.
All three fixed after the run (chip and badge at `z-10`, no opacity on the status line, buttons on
the chip's left near the right edge, hint `max-w-[11rem]`, footer covering the sheet's padding)
with unit and e2e checks. Rerun 2026-11-16 on d7b2579 with FLAGS_FORCE "1" (the hint's seen-key
renamed in that build only, so the hint showed again): NL-01, NL-04 (bottom right: − / + / eye on
the chip's left, all take clicks), NL-10 and NL-16 (nothing under the footer) pass. Not run: NL-12
(human), NL-19 (no prompt due), NL-17's free half (no free device). Logs:
test-runs/2026-11-16-design-b-new-look-2/run.md, test-runs/2026-11-16-design-b-rerun/run.md.
Run 2026-11-17 on the cosmetic fixes (FLAGS_FORCE "1"): NL-04's buttons over the status line and
NL-10's badge at both edges pass; it also found a badge drag released near the panel's left edge
never ending (the release never reached the app) and the chip hanging off the panel at the right
edge. Both fixed and rechecked in the same run (626f49fc). Log:
test-runs/2026-11-16-design-b-cosmetic-fix/run.md.
Run 2026-11-19 on the final head (claude/redesign-b-p3 61de1d8 with dev c42fbbf merged locally (83fc093, not pushed); FLAGS_FORCE "1,pro=0", then "1" for NL-09's
second half and NL-17): NL-01–NL-09, NL-11, NL-13, NL-14 (Clear cancelled, not confirmed: it
would empty the device's 33-speech report), NL-16's device half, NL-18 and NL-20 passed, with
1min Role (0:30 · 0:45 · 1:00) standing in for Short Roles and ChairToast3 for Table Topics
Speech. NL-14's copy went to the "Copy the report" sheet (Zoom refused the clipboard). Not run:
NL-10, NL-15, NL-16's club half and NL-17's club half (the device had dropped out of its club;
it is now personal Pro), NL-17's free half (no free device), NL-19 (needs a debug build),
NL-12 (human). Findings, none blocking: after Finish a tab switch puts the finished speaker
back on the card (useLiveTimer's useState(currentSpeaker?.name); the context never clears
currentSpeaker), and the idle card shows that snapshot's old times after a rules edit; on a
personal-Pro device with no club, ⋯ → "Join my club with a code" opens a Pro sheet with no code
field. Log: test-runs/2026-11-19-design-b-stack-final/run.md.

Run 2026-11-24 (factory/167 9d094d6, the steps #167 touches; dev e2c40064 with FLAGS_FORCE "1,pro=0", then
c5175c33 with "1"): NL-01, NL-09, NL-10, NL-15, NL-16's club half and NL-17's club Pro half passed (no Leave for
the owner; ⋯ has no "Join my club" row on a Pro device). NL-20 ⏭ (this device closed the note before), NL-17's
free half ⏭ (no free account). The other steps were not rerun: #167 does not touch them; they last passed on
61de1d8 (2026-11-19). Log: test-runs/2026-11-24-167-zoom-pass-2/run.md.

Run 2026-11-26 (factory/168 ed3d673, NL-21 only; dev f760ce3a with FLAGS_FORCE "1,pro=0", Zoom on macOS, device in
Claude Test Club): steps 1-5 passed, with Regular Speech (5:00/6:00/7:00) for Standard Speech, Tech Tip
(3:00/4:00/5:00) for Ice Breaker and 1-2min Role (1:00/1:30/2:00) for Table Topics Speech, and the device's 6
ticked-off rows ahead ('8 of 9' for '2 of 3'). Paste → One per line imports the rows (the sheet's first click on
Add only focused it); tapping a row on the Agenda tab puts that speaker on the timer. Step 1: the real video was
blue at 0:58 and green at 1:13 (Dana's 1:00). Step 2: with the role staged, the speaker chip showed the amber dot
and its hover label read 'On the agenda · 9 of 10. Unsaved changes'; the list then opened with the name field
blank (the staged name was still Dana); Return (key code 36, not `cliclick kp:return`) gave 'Updated Dani on the
agenda'. Step 3: Eve and Fay added during Dani's speech: opener 'Add a speaker after Eve' before Fay went in, list
order Dani, Eve, Fay, the count-up untouched on real video, Finish loaded Eve. Step 4: Guest saved after Eve
(ahead of Fay), 'Back to agenda · next: Guest' after Switch again, which loaded Guest. Step 5: 'At the end of the
agenda' still chosen after ⋯ → Refresh app, Speaker options collapsed on open. Not proven: PostHog
`speech_finished` for Dani (no key on a deploy from outside the main checkout; the Agenda row reads 'Tech Tip ·
01:08 · blue') and `toastmaster_speaker_insert_position` (webview inspector off; the UI after the refresh instead).
The other new-look steps were not rerun. Log: test-runs/2026-11-26-168-on-the-spot-speakers-2/run.md.

Run 2026-11-28 (factory/160 c5fe7f9, #160's steps; dev 623ff0a2 with FLAGS_FORCE "1,pro=0", then 337875ad
with "1"; Zoom on macOS, device in Claude Test Club): NL-01, NL-11, NL-17's club Pro half and NL-23 (both
halves) passed. The top row has no Pro chip; the footer reads Feedback, "Pro coming soon" with a lock (the
amber "Pro" under "1") and Buy me a coffee, one line each at the panel's ~362 pt (Zoom would not let the
panel be dragged wider; 360 and 400 px are in e2e). ⋯ has no Send feedback or Rate the app. The Feedback
menu opens above its column and closes on Escape and on a click on the card; Send feedback opens the form
in the panel, Rate the app the listing. Buy me a coffee stops at Zoom's "Accessing Untrusted Web Site"
naming www.toastmusters.com/coffee on the dev app (the pass), and dev's `/coffee` answers 302 to
buymeacoffee.com/shuhao. PostHog: `cta_clicked` `{patron, zoom-footer, new}` twice,
`feedback_button_clicked`, `review_prompt_accepted` `footer`. NL-17's free half ⏭ (no free account). The
other steps were not rerun: #160 does not touch them. Log: test-runs/2026-11-28-160-patron-coffee-link/run.md.

2026-12-07, production: Buy me a coffee stopped at "Accessing Untrusted Web Site … www.toastmusters.com"
although the production allow list has toastmusters.com (Approved). Zoom matches the host exactly, so the
"stop on dev is the pass" reading above was wrong: production stops too. `openExternalUrl` now hands Zoom
the apex (`zoomOpenableUrl` in `packages/shared/appLinks.js`) for every www.toastmusters.com link: NL-11,
NL-23 and the connection notice's "use the browser timer", which no step here reaches.
`e2e/zoom.external-links.spec.js` checks what `openUrl` is given; NL-11 and NL-23 were rewritten for it.

Run 2026-12-07 (fix/zoom-links-apex-host 9d08c28; dev a6118c42 with FLAGS_FORCE "1,pro=0"; Zoom on macOS):
NL-11 and NL-23's first half passed. Buy me a coffee, twice, opened new Chrome tabs straight on
buymeacoffee.com/shuhao, and How-to videos one on www.toastmusters.com/tutorials, with no "Accessing Untrusted
Web Site" stop. The Feedback menu, Send feedback and Rate the app (the Marketplace listing, unchanged) behaved
as the step says. PostHog: `cta_clicked` `{patron, zoom-footer, new}` twice, `tutorials_opened`,
`feedback_button_clicked`, `review_prompt_accepted` `footer`. NL-23's second half (club Pro device) not rerun:
the URL does not depend on the plan. The other steps were not rerun. Log: test-runs/2026-12-07-apex-links/run.md.

### NL-24 · auto · Pro: the paste sheet reads a text no format matched with AI, and takes an upload (#111)
Do: deploy with FLAGS_FORCE "1" (the new look, `pro` and `agenda_ai` on) on a Pro device.
Agenda tab → Paste (or "Paste your agenda" on an empty agenda). Paste
`e2e/zoom-client/fixtures/agenda-import/agenda.txt` into the box. Press "Read with AI"; when
the list appears, press Back. Then press "Upload a photo or file" and pick
`fixtures/agenda-import/agenda.pdf` in the macOS file dialog (⌘⇧G, the path, Return, Open);
when the list appears, press "Add N speakers".
Expect: the sheet fits the panel with no sideways scroll. After the paste: "We don't
recognise this format.", the main button reads "Read with AI", and "Upload a photo or file"
with a PRO tag sits under Cancel and the main button. "Read with AI" shows "Reading your
agenda…", then "AI found N speakers." with a list (the same people as
[agenda-import](agenda-import.md) IM-09). Back returns to the text, which is still there. The
upload opens the system file dialog; after Open, "Reading agenda.pdf…", then "AI found N
speakers in agenda.pdf." After the confirm the sheet closes and the Agenda list has N rows.
Evidence: screenshots of the sheet in each state. Request log: two `POST /api/agenda/import`
→ 200. PostHog `agenda_imported` with `import_type: "ai"`, `source: "file"`.
Then "Clear the agenda".

Run 2026-11-30 (feat/111-agenda-import 8ca49d0, NL-13 and NL-24 only; dev 54eb52e8 with
FLAGS_FORCE "1", Zoom 7.2.5 on macOS 26.7.2, device in Claude Test Club with the club role list):
both passed. NL-13 with "NL One (1min Role)" for the hidden Short Roles and ChairToast3 picked
for NL Two: "EasySpeak agenda: 7 speakers found." / "Add 7 speakers" (all seven rows red on
this device), then "Found 2 speakers, one per line. 1 needs a role: you pick it after import." /
"Add 2 speakers"; NL Two red until the pick; NL One on the card as 8 of 9 with "Up next NL
Two · ChairToast3"; the video still blue at 0:19 and green at 0:35. NL-24: "Read with AI" gave
"AI found 10 speakers." in 5.5 s, Back kept the text, the upload opened the macOS file dialog
and agenda.pdf gave "AI found 10 speakers in agenda.pdf." in 6.2 s, and the confirm left 10
rows; two `POST /api/agenda/import` → 200 from the `zoom.` host, `agenda_imported` with
`import_type: "ai"`, `source: "file"` in PostHog. The other steps were not rerun, so the spec
stays stale. Log: test-runs/2026-11-30-111-agenda-import-zoom/run.md.
Since 7ec6ec8 (2026-12-01) the read also sends each role's times and Workers AI's model chooses
between roles by length (see [agenda-import](agenda-import.md)): NL-24's Do and Expect hold,
the roles in its list may differ from this run's. Not rerun on it.

Run 2026-12-07 (fix/zoom-copy-native 23ff191, NL-14 only; dev a5691d0b with FLAGS_FORCE "1,pro=0",
Zoom 7.2.5 on macOS 26.7.3, ChairToast1 0:30 · 0:45 · 1:00): passed. Two speeches, 0:11 and 1:43
(OVER TIME, with the grace note under the list); 17 speeches on the device. Copy report gave
"Copied to clipboard" and "✓ Copied" with no "Copy the report" sheet, and `pbpaste` (a sentinel
on the clipboard before the click) held the header and 17 tab-separated rows, today's two
included: the copy that Zoom refused on 2026-11-19 now lands. Clear asked first; cancelled, not
confirmed (it would empty the device's 17-speech report). The other steps were not rerun, so the
spec stays stale. Log: test-runs/2026-12-07-copy-in-zoom/run.md.

### NL-25 · auto · Learn more tours the panel
Do: with FLAGS_FORCE "1,pro=0", clear `toastmaster_new_look_banner_closed`, open the app and go
to the Report tab. Click "Learn more" on the banner. Click Next through every step, then Done.
Do it again and press Escape on step 2.
Expect: the panel goes to the Timer tab and dims; a blue ring circles one thing at a time with a
white card beside it (never over it) reading "1 of 7" to "7 of 7": the Agenda / Timer / Report /
Poll switch, the Poll tab on its own ("Poll, at the end"; FLAGS_FORCE "1,pro=0" has `polls` on),
the speaker and role row of the timer card, the 16:9 preview with its colour dots, Start
and Reset, the Look & sound rows, and the ⋯ button (whose card says the tour is there any time),
each with its title and a line saying what it is. Nothing under the dim takes a click. Done (or
Escape) removes the dim and the ring; the banner is still there.
Evidence: screenshots of each step; PostHog `new_look_learn_more_clicked`, `guide_opened`
(`look: "new"`, `source: "banner"`), then `guide_closed` with `step: 7, completed: true` and with
`step: 2, how: "escape"`.

### NL-26 · auto · Revert to old look, and back
Do: with FLAGS_FORCE "1,pro=0", click "Revert to old look" on the banner. Close the app (Apps →
Close all) and reopen it. Then click "Use the new look".
Expect: today's panel (AGENDA / LIVE / REPORT tabs) replaces design B at once, with "Old look: you
switched back on this device, until January 30. Use the new look" above the tabs; the video keeps its colour and
the timer what it was. It is still today's panel after reopening. "Use the new look" brings design
B back at once, with its banner.
Evidence: PostHog `new_look_reverted` (`source: "banner"`), the person property
`new_look_reverted: true`, then `new_look_restored` and `new_look_reverted: false`;
`localStorage.toastmaster_new_look_choice` is "old" between the two clicks and "new" after.

### NL-27 · auto · With `new_look` on, today's panel is still the default and offers the try
Do: with FLAGS_FORCE "1,pro=0" and the NL-27 needs (no choice on the device), open the app. Click
"Take the tour" on the banner, press Escape. Click "Try the new look". Close the app (Apps → Close
all) and reopen it. Then deploy FLAGS_FORCE "1,new_look=0,pro=0" and Refresh app.
Expect: today's panel opens, not design B, with "A more modern look is ready. Try it now: it
becomes everyone's timer on January 30." above the tabs, with "Try the new look", "Take the
tour" and an ×, and no "Coming soon" notice. Take the tour walks today's panel (guide GD-02's
five steps) and leaves the banner up. "Try the new look" draws design B at once, with its own
banner; the video keeps its colour. It is still design B after reopening. With `new_look` off,
Refresh app opens today's panel, with no offer.
Evidence: screenshots; PostHog `new_look_try_shown`, `guide_opened` (`look: "classic"`,
`source: "banner"`), `new_look_tried` (`source: "old_look_banner"`, `took_tour: true`) and the
person property `new_look_tried: true`; `localStorage.toastmaster_new_look_choice` is "new".

### NL-28 · auto · ⋯ → Back to the old look, after a try
Do: with FLAGS_FORCE "1,pro=0" again and design B open after NL-27's try, close its banner (×).
Open ⋯, click "Back to the old look". Then click "Use the new look".
Expect: ⋯ ends with "Back to the old look". It draws today's panel at once, with "Old look: you
switched back on this device, until January 30. Use the new look" and no offer; "Use the new
look" brings design B back.
Evidence: PostHog `new_look_reverted` (`source: "more_menu"`, `revert_count` the device's switches
back so far), then `new_look_restored`; `toastmaster_new_look_choice` "old", then "new".

### NL-29 · auto · Design B asks how the new look is going, once
Do: with FLAGS_FORCE "1,pro=0" and the device on design B, set
`localStorage.toastmaster_new_look_prompts` to
`{"newLook":{"days":["2026-11-30"],"speeches":2,"reverts":0}}` (two speeches on an earlier day;
this key is the device's own and never synced) and Refresh app. Time one speech (a name, Start, Stop, Finish). Wait.
Pick 4, type "Bigger Start button", Send. Time another speech.
Expect: about 2.5 s after Finish a sheet rises: "How do you like the new look?", five buttons 1 to
5 with "Not for me" and "Love it" under the ends, "What would you change? (optional)", Not now, and
Send (greyed until a rating is picked). Send thanks, and the sheet goes. After the second speech,
nothing.
Evidence: screenshot of the sheet; PostHog `periodic_prompt_shown` (`prompt: "new_look"`),
`new_look_feedback_sent` (`rating: 4`, `has_comment: true`), `periodic_prompt_answered`;
`toastmaster_new_look_prompts` holds `newLook.speeches` 3 over two days and
`prompts.new_look.asks` 1, and `toastmaster_prompts` (synced) has neither.

### NL-30 · auto · The second switch back asks why, once
Do: with FLAGS_FORCE "1,pro=0" and the device on design B, ⋯ → Back to the old look. Wait 5 s.
"Use the new look", then ⋯ → Back to the old look again. Type "I missed the display menu", Send.
"Use the new look" and go back a third time.
Expect: the first switch back asks nothing. About 2.5 s after the second, today's panel shows
"What made you switch back?" with one line, Not now and Send; Send thanks, and it goes. The third
switch back asks nothing.
Evidence: screenshot; PostHog `new_look_reverted` with `revert_count` 1, 2, 3,
`periodic_prompt_shown` (`prompt: "new_look_revert"`) once, `new_look_revert_reason_sent`.

### NL-31 · auto · Roles & timing rules: Bulk edit roles opens as a sheet of its own and keeps the rules' draft (#241)
Do: with FLAGS_FORCE "1,pro=0" and the device on design B, ⋯ → Roles & timing rules. Open the
first role and set its Green 5 seconds later, without saving (note the role and both times).
Press "Bulk edit roles", beside "Add role". Press Escape. Press "Bulk edit roles" again; click in
the box, press ⌘↓ and paste `Ah Counter: 1–2 min` (`LC_ALL=en_US.UTF-8 pbcopy`, ⌘V). Press
"Review changes", then "Apply 1 change". Then close the rules sheet with its Close button,
without Save, and open ⋯ → Roles & timing rules again.
Expect: the button sits in one row with "Add role", in the same dashed style. It opens a sheet
titled "Bulk edit roles" in place of "Roles & timing rules": one sheet at a time, no sideways
scroll at the panel's width. Its first line ends "Edit it or paste over it. Nothing changes
until you review and save.", and with `pro` off there is no "Read it with AI" and no "Upload a
photo or file". Cancel sits left of "Review changes". The box holds one line per role the rules
sheet lists, in its order, the first role at its new Green (the draft, not the stored times),
and the line under it reads "N roles in the format." Escape brings the rules sheet back with the
edit still there. After the paste, "N+1 roles in the format."; the review reads "1 added · N
unchanged", with "Ah Counter" and "1:00 / 1:30 / 2:00 · grace 0:30" under Added. Apply closes
the bulk sheet, and the rules sheet comes back with a closed row "Ah Counter 1:00 · 1:30 · 2:00"
at the end and the first role's edit kept. After closing without Save and reopening: no Ah
Counter row, and the first role at its stored times.
Evidence: screenshots of both sheets. PostHog `roles_bulk_edit_opened` (`surface: "zoom"`,
`look: "b"`, `roles: N`) twice, `roles_bulk_edit_read` (`via: "format"`, `input: "text"`), and
`roles_bulk_edit_applied` (`added: 1`, `changed: 0`, `removed: 0`); no `role_added`. Request
log: no `POST /api/roles/import`. Page script: `toastmaster_role_rules` the same before and
after. If the device has a role named Ah Counter, paste `Joke Master: 0:30 / 0:45 / 1:00`
instead, and expect that row. The classic dialog, the AI read and the upload are
[roles-bulk-edit](roles-bulk-edit.md); its RB-12 opens this sheet with `pro` on.

### NL-32 · auto · Agenda: Create these roles from the paste sheet and from the red banner (#241)
Do: with FLAGS_FORCE "1,pro=0" and the device on design B, Agenda → Paste your agenda (or Paste).
Paste agenda-import IM-16's five lines (`printf … | pbcopy`, ⌘V). Press "Create these roles (3)";
tick Grammarian; press "Create 1 role". Press "Add 5 speakers". Then press "Create these roles (2)"
in the red banner, tick Word of the Day and press Back.
Expect: under "Found 5 speakers. …" the blue box "3 roles aren't in your list: Grammarian, Ah
Counter, Word of the Day." The sheet's title becomes "Create roles", one sheet at a time: three
unticked rows with their times as in IM-16, Back left of "Create roles", no sideways scroll at
the panel's width. After Create: the toast "Created Grammarian" and the paste sheet again, "Found
5 speakers. 3 need a role: …". After adding, the banner "3 rows need a role. Nothing was guessed:
pick one of your roles on each red row." with "Create these roles (2)" under it; it opens a sheet
titled "Create roles"; Back closes it with nothing created.
Evidence: screenshots of both sheets and the banner. PostHog `agenda_roles_created` (`step:
"paste"`, `created: 1`). Request log: no `POST /api/agenda/import`. Then Clear the agenda and
remove Grammarian in Roles & timing rules. Not run in the real client when added (2026-12-15):
panel UI only; `e2e/zoom.create-roles.spec.js` ("new look, Pro: the AI review offers the roles it
read…") and `b/AgendaReport.test.jsx` ("creates the roles a paste names…", "creates them from the
"rows need a role" banner too") stand in.

### NL-33 · auto · With both banners closed, the display menu still leads to the new look
Do: with FLAGS_FORCE "1,pro=0" and the needs above (no choice on the device, today's panel), close
"A more modern look is ready" (×) and Refresh app. Open the display menu (the "Timer + Camera"
button) and click "Use the new look". ⋯ → Back to the old look, close the "Old look:" line (×),
Refresh app, and use the display menu's "Use the new look" again.
Expect: no banner after either ×. Both times the menu ends with "Use the new look · For
everyone from January 30", under "Take the tour", reachable at the panel's width. A click draws
design B at once and the video keeps its colour.
Evidence: screenshot of the menu; PostHog `new_look_tried`, then `new_look_restored`, both with
`source: "display_menu"`; `toastmaster_new_look_choice` "new" after each. Afterwards remove
`toastmaster_new_look_try_closed` and `toastmaster_old_look_note_closed`. Not run in the real
client when added (2026-12-24): see the first note under Not covered.

### NL-34 · auto · Times set for the Custom role stay across tabs and looks, and the card shows them (#379)
Needs Custom in the role list, as timer-core TC-32, with its saved times at 0:30, 0:45 and 1:00. Timer + Camera.
Do:
1. Timer tab, role Custom: Green 0:15, Yellow 0:30, Red 0:45. Open Report, then Timer. Read the card, press Start, let it pass
   0:45, Finish.
2. ⋯ → Back to the old look, read the fields, set Green to 0:20 there, then "Use the new look".
3. Agenda tab, add `Own Times`, role Custom; look at the times, set Green 0:25 and add. Read the row.
Expect:
- 1: after Report the fields still read 0:15, 0:30, 0:45 and the card "Ready · green at 0:15". On the video green comes at 0:15,
  yellow at 0:30 and red at 0:45.
- 2: today's panel shows the same three times; back in the new look the card says "Ready · green at 0:20".
- 3: the form starts on the saved 0:30, 0:45, 1:00. The row shows its own 0:25, not the saved 0:30.
Evidence: screenshots of the card after each part, and of the video at 0:16, 0:31 and 0:46 in part 1.
Then: delete the agenda row.

## Not covered
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): Custom's times live with the speaker on the clock instead of in the
  Timer tab, so a tab visit or a change of look loses none, and the card and Start read the same ones. An agenda row shows
  its own Custom times, and the Agenda tab's form starts on the saved ones. NL-34 is new for it; its part 1 wants a real run, as the
  thresholds Start uses can differ from before; not run yet. Stand-ins: `e2e/zoom.new-look.spec.js` and
  `e2e/zoom.new-look.try.spec.js` ("… (#379)"), in Chromium and WebKit, `LiveTab.customTimes.test.jsx` (both looks) and
  `b/AgendaReport.test.jsx`.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): the Timer tab,
  the rules sheet and the Agenda tab's form read min:sec or seconds from one shared setting, where each
  kept its own copy. NL-16 gains a last part for it. No SDK call changes, so not the Zoom-only surface:
  `e2e/zoom.new-look.spec.js` "the time format changes in the rules sheet, on the Timer tab and in the
  Agenda tab together (#348)" stands in, in Chromium and WebKit. Not rerun.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): design B's tabs, agenda, timer card and speaker controls, and the count-up and badge buttons on the preview get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` ("new look") stands in. Not rerun.
- Part run, 2026-12-30, on 307e943 (dev 491080a3, FLAGS_FORCE "0,new_look=1"), Zoom for Mac only: NL-04 passes with the
  count-up's new sizes (#335), after the video was turned off and on. Before that the count-up was twice too big on the
  video, because the saved camera size was not the one Zoom was sending: see [timer-core](timer-core.md)'s note of the
  same day. The other steps were not rerun, so `verified_at`, `verified_on` and `status` stay as they are.
- Reviewed against email on by default (`feat/email-default-on`, 2026-12-29): the footer's Feedback button loses the red dot and its "Feedback, new" name, and the first-open memory behind it (`markEmailSwitchSeen`); the switch in the Feedback menu now starts on. The three columns, their labels and NL-11's menu items do not change, and no NL step mentioned the dot, so no step moves. The note above about a dot on Feedback no longer applies. `e2e/zoom.email-updates.spec.js` (new look) and `e2e/zoom.new-look.spec.js` stand in. Not rerun.
- Added 2026-12-24 (`feat/new-look-way-back`): "Use the new look" at the end of today's panel's
  display menu (`OverlayModeMenu.jsx`) while `new_look` is on, NL-33. Until then a device that closed
  its banner had no way to design B before January 30. NL-26 to NL-28 are unchanged: the banners and
  their × work as before. Panel UI only: it makes the same choice the banners' buttons make
  (`setNewLookChoice`) and no SDK call is new or moved, so no Zoom run yet; the release check runs
  it. Stand-ins, Chromium and WebKit, in `e2e/zoom.new-look.try.spec.js`: "with the offer closed, the
  display menu still leads to the new look" (360 and 400 px), "back on the old look with its note
  closed, the display menu still leads to the new look" and "the display menu does not mention the
  new look while new_look is off"; the PostHog events in `OverlayModeMenu.test.jsx`.
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): the footer's Feedback menu gains a switch, "Email me about new features", with "Learn more" under it, and Feedback can carry a dot, both only where the Worker offers it (a mailing address set, a stored contact), so on dev as deployed the footer is unchanged. The three columns and their labels do not change. `b/Sheet.jsx`'s keyboard handling moved into `b/useDialogFocus.js`, which Learn more shares, with two changes: Tab returns to the sheet when the control that had focus was disabled or removed, or after a press on the sheet's own text, and with one sheet over another only the top one answers Tab and Escape. No NL step moves. `apps/zoom-app/src/b/Sheet.test.jsx`, `e2e/zoom.email-updates.spec.js` (new look) and `e2e/zoom.new-look.spec.js` (the footer's Feedback menu at 360 and 400 px) stand in.
- Reviewed against the sign-in hand-off (`feat/zoom-web-handoff`, 2026-12-20, `UpgradeModal.jsx`):
  the Pro sheet's "See everything in Pro" and "Manage your club" open signed-in links
  ([web-handoff](web-handoff.md)); what the sheet shows is unchanged, so no NL step moves. Not rerun.
- Reviewed against the Home URL cutover (`chore/zoom-home-url-cutover`, 2026-12-12, #81):
  `appLinks.js`'s install fallback (`ZOOM_INSTALL_URL`) and the two support help links move from
  `www.timer.simple-tech.app` to `www.toastmusters.com`. No NL step opens them: the help links
  belong to the connection notice and the web sign-in failure, and the install fallback is used
  only when the shell carries no stamped link. The links NL-11 and NL-23 open are unchanged. No
  step moves; `worker/production-hosts.test.js` checks the new values.
- Reviewed against the Pro launch promotion (`feat/pro-launch-promotion`, 2026-12-16,
  `UpgradeModal.jsx`): while `pro` is on and the launch offer in `packages/shared/promotion.js`
  is live, one green line sits above the Monthly / Yearly buttons ("Launch price applied at
  checkout…", the owner's `checkoutLine`). It ships dark, and no SDK call is new or moved: panel
  text only. On design B the Upgrade sheet renders the same body, so the line is there too.
  No NL step looks at the price buttons' surroundings; none moves. `UpgradeModal.test.jsx` ("the
  launch offer beside the prices") and `e2e/zoom.promotion.spec.js` stand in.
- Reviewed against #241, Bulk edit roles (`feat/241-roles-bulk-edit`, 2026-12-12): `b/RulesSheet.jsx`
  gains "Bulk edit roles" beside "Add role", which opens `packages/ui/RolesBulkEdit.jsx` as a
  sheet of its own in place of the rules sheet, and the Upgrade dialog in place of both when a
  free plan presses a locked AI control (NL-31 added, not run). `hooks/useRulesEditor.js` keeps
  the bulk edit in the draft: roles a bulk edit takes out wait in `removedRoles` and are removed
  only by Save (a built-in hidden, as Remove does), `bulkRules` / `bulkOrder` give the box the
  list on screen, and Reset all brings back a built-in a bulk edit took out. Add role now opens
  the row it made by its id, so a role a bulk edit adds stays closed, and deleting the newest
  new row no longer opens the one before it. NL-16's Do and Expect hold. Panel UI only: no SDK
  call is new or moved, so not run in Zoom; `e2e/zoom.roles-bulk-edit.spec.js` ("design B" ›
  "Bulk edit roles opens in place of the rules sheet, and Apply brings the rules sheet back
  with the change (AC-1, AC-14)", Chromium and WebKit) and `b/RulesSheet.test.jsx` stand in.
  What only the real client shows (the macOS file dialog, the AI read from the `zoom.` host) is
  in [roles-bulk-edit](roles-bulk-edit.md).
  Reviewed again against #241's review fixes (2026-12-12): `UpgradeModal.jsx`'s free pitch, the
  Upgrade sheet in design B, gains one line, "AI turns a meeting guide or timing card into your
  roles", after the agenda's, while `roles_ai` is on; NL-17 does not list the sheet's lines, so
  it holds (`UpgradeModal.test.jsx` "lists the roles read alone while only roles_ai is on" and
  the three cases beside it stand in). In `hooks/useRulesEditor.js`, a row made with Add role
  and named after a role a bulk edit took out now brings that role back on Save, where it said
  "already exists" (`EditRulesModal.test.jsx` "brings back a role it took out when Add role
  gives a new row its name, as the same role"). The box no longer writes "+ 0:15" on Custom (a
  built-in's default grace is its own); NL-31 quotes no line of the box. Still no step moves.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `useLiveTimer.test.jsx` gains the badge-repaint tests; design B reads the same hook, so NL-10's badge on the video now also comes back after ⋯ → Refresh app. No step moves. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Reviewed (`feat/pro-list-club`, 2026-12-09): `b/TopBar.jsx` greys the Poll tab with a small lock while polls are
  locked (as today's POLL tab and the Sounds button); `b/RulesSheet.jsx` shows a free plan with no
  club a locked "Share these timings with your club" with See Pro; `b/ReportTabB.jsx`'s archive
  offer now carries a lock instead of the sparkle. The Cards sheet's custom sets are Pro
  ([club-card-sets](club-card-sets.md) CC-10). NL steps run as Pro on a club device, which sees
  none of these locks, so no NL step moves. Panel UI only: `e2e/zoom.pro-gating.spec.js` ("design
  B" block) and `b/TopBar.test.jsx`, `EditRulesModal.test.jsx` stand in.
- The Poll tab for everyone (`feat/polls-locked`, 2026-12-08): `b/TopBar.jsx` always shows the
  Poll tab, and `b/NewLookShell.jsx` always renders it, locked until `polls` and Pro are the user's
  ([meeting-polls](meeting-polls.md) MP-24). The tour's Poll step goes to everyone. NL-25 ran with
  `polls` on, so its seven steps stand. The top row reads Agenda, Timer, Report, Poll for everyone
  (`e2e/zoom.new-look.spec.js` at 360 and 400 px). Not run in Zoom.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `b/LookRows.jsx` marks each row (`data-tour="look-<id>"`) for the Pro tour, and `b/TimerTab.jsx` opens the Sounds or Cards sheet when the Pro sheet's "Open" asks. `b/NewLookShell.jsx` mounts the Pro tour. NL-17's Pro sheet now leads with "What's in your Pro" (reworded). The 2026-11-19 finding that ⋯ → "Join my club with a code" on a personal-Pro device showed no code field is fixed: the field is "Join your club with a code". Not rerun in Zoom; [pro-help](pro-help.md) and `e2e/zoom.pro-help.spec.js` cover it. Reviewed again after the review fixes: the Pro tour also counts a start from the sheet, waits for any full-panel overlay or open menu, and a refused code alerts once. Still no step moves.
- Reviewed against the Pro list rework (`feat/polls-locked`, 2026-12-09, `UpgradeModal.jsx`): NL-17's Pro sheet now lists the club as its first row instead of a "Your club: <club>" block below; the step text says so. Panel UI only; `e2e/zoom.pro-help.spec.js` stands in. No NL step renumbered.
- The new look's two questions (`feat/new-look-feedback`, 2026-12-08, the owner's rules): "How do
  you like the new look?" once per device on design B, from the first Finish that makes two days
  and three speeches on it (NL-29); "What made you switch back?" once, from the second switch back
  (NL-30; the first is often just a look around). Both are ordinary panel UI: no SDK call is new or
  moved, and FINISH only counts the speech for design B as well. Their counts and asks live in
  `toastmaster_new_look_prompts`, on the device only: `toastmaster_prompts` syncs across a Pro
  account's devices, and the look is chosen per device. So NL-29 and NL-30 are not run in
  Zoom; `e2e/zoom.new-look.feedback.spec.js` stands in (Chromium and WebKit), with
  `PeriodicPrompts.test.jsx`, `NewLookFeedbackModal.test.jsx` and `promptScheduler.test.js`. The
  two PostHog surveys exist since 2026-12-08 (API mode, ids in `packages/shared/surveyIds.js`), and
  each answer goes to them under its question id as well as in `new_look_feedback_sent` /
  `new_look_revert_reason_sent` (`chore/new-look-survey-ids`); NL-29 and NL-30's steps are
  unchanged, and the answer then shows on the survey's Results tab.
- The Poll tab in the tour (`fix/tour-poll-voice-gap`, 2026-12-08): `b/TopBar.jsx` marks the Poll
  tab `data-tour="poll-tab"`, and with `polls` on the tour rings it right after the switch. NL-25
  counts seven steps. Panel UI only, not rerun in Zoom; `e2e/zoom.new-look.banner.spec.js` ("with
  meeting polls on, the tour shows the Poll tab right after the tabs", Chromium and WebKit) stands
  in, with [guide](guide.md) GD-04.
- Reviewed against the tour's auto-start (2026-12-08): `App.jsx` starts the guided tour by itself
  on today's panel only, for someone new (a fresh device and an account the Worker has never
  seen); design B never starts it, and a device on design B has chosen it, so it is not fresh. No
  step moves; [guide](guide.md) GD-05 and `e2e/zoom.guide.spec.js` cover it.
- Reviewed against "today's panel by default" (2026-12-07, the owner's call): design B is opt-in
  until it becomes everyone's panel on January 30. `new_look` no longer draws it: with the flag
  on, today's panel stays the default and offers "Try the new look"; design B draws only on a
  device that chose it, and the flag going off sends it back (`hooks/useNewLook.js`). The
  `new_look_try` flag is gone, folded into `new_look`. The banners announce the date: "for
  everyone from January 30" (design B), "it becomes everyone's timer on January 30" (the offer),
  "until January 30" (the old-look note). Every design B step now needs the device on design B
  (needs updated); NL-20, NL-26, NL-27 and NL-28 reworded, `tried` dropped from
  `new_look_reverted` (every device on design B chose it). Panel UI only: the Playwright specs
  that test design B choose it first (`e2e/support/newLook.js`), and
  `e2e/zoom.new-look.try.spec.js` checks the default and the try.
- Reworded 2026-12-07: both banners say what the new look is in general terms ("A cleaner, more
  modern timer.", "A more modern look is ready.") instead of where the timer and settings moved.
  NL-20 and NL-27's quoted text updated; nothing else moves.
- Reviewed against "Try the new look" (2026-12-07): the device's look is one choice now,
  `toastmaster_new_look_choice` ("new" / "old", `hooks/useNewLook.js`), replacing the opt-out key;
  design B draws where `new_look` is on or where the device chose "new" while the new release flag
  `new_look_try` is on. Today's panel gets `components/OldLookBanner.jsx` (Try the new look, Take
  the tour) while `new_look_try` is on, `OldLookNote.jsx` shows whenever either flag opens design B
  and its "Use the new look" now chooses "new", the banner's Revert reports `tried`, and ⋯ gains
  "Back to the old look" for a device that chose design B itself (`b/MoreMenu.jsx`). NL-26's
  evidence reworded; NL-27 and NL-28 added. Panel UI only, no SDK call moves: a try swaps the panel
  as a revert does. Stand-ins: `e2e/zoom.new-look.try.spec.js` (the offer at 360 and 400 and alone;
  none with the flag off; the tour from it; try → reload → ⋯ Back → Use the new look; the flag off
  sends a tried device back; × across a reload) and `e2e/zoom.new-look.banner.spec.js` (Revert and
  back); events in `OldLookBanner.test.jsx`, `NewLookBanner.test.jsx`, `TopBar.test.jsx`,
  `OldLookNote.test.jsx` and `App.guide.test.jsx`.
- Reviewed against the guided tour for both looks (2026-12-07): `b/NewLookTour.jsx` became the
  shared `components/GuideTour.jsx` (steps in `components/guideSteps.js`), with a sixth step on
  Start and Reset (`data-tour="controls"` in `b/TimerCard.jsx`), events renamed to `guide_opened`
  and `guide_closed`, and ⋯ → Take the tour (`b/MoreMenu.jsx`, `b/TopBar.jsx`,
  `b/NewLookShell.jsx`). NL-25 reworded (six steps, the new events) and NL-11's ⋯ list gains
  Take the tour; the ⋯ entry itself is [guide](guide.md) GD-04. Panel UI only, no SDK call moves:
  `e2e/zoom.new-look.banner.spec.js` stands in (Learn more's six steps; ⋯ → Take the tour from the
  Agenda tab) with `GuideTour.test.jsx`, `TopBar.test.jsx` and `NewLookShell.test.jsx`.
- Reviewed against the new-look banner (2026-12-07): the one-line "New look:" announcement
  (`new-look-2026-11`) is retired for `b/NewLookBanner.jsx`, which adds "Learn more" (the
  `b/NewLookTour.jsx` tour) and "Revert to old look" (a per-device opt-out in
  `hooks/useNewLook.js`; `components/OldLookNote.jsx` offers the way back on today's panel). NL-20
  rewritten, NL-25 and NL-26 added. Panel UI only: no SDK call is new or moved (a revert swaps the
  panel, as the flag answer landing on a device's first open already does, and remounts
  `useLiveTimer`, as a tab switch does), so no Zoom run yet; the release check runs them. Stand-ins:
  `e2e/zoom.new-look.banner.spec.js` (banner at 360 and 400, the tour's ring around each target
  with the card beside it, clicks held under the dim, Revert and back across reloads, the ×
  across a reload) and `e2e/zoom.new-look.spec.js` "the top banner says the new look is in…";
  the PostHog events in `NewLookBanner.test.jsx`, `NewLookTour.test.jsx` and
  `OldLookNote.test.jsx`.
- Reviewed against the paste sheet's shorter note (2026-12-07, fix/agenda-import-choices): for a
  text no format matched, the amber note now reads "Recommended: AI finds speakers and roles." and
  "Or add each line as a speaker, headings too." The main button is still "Read with AI", so
  NL-24's Do and Expect hold. `b/AgendaReport.test.jsx` only went back to dev's version. Wording
  only, so no Zoom run: `e2e/zoom.new-look.spec.js` "agenda: Pro reads a paste no format matched
  with AI, from the sheet…" and `e2e/zoom.agenda-import.spec.js` "Pro: a text no format matched
  recommends the AI read in a line…" stand in.
- Reviewed against the centred clock (2026-12-07): the card's clock and status line now sit in the
  middle of the preview, with or without the chip and badge, instead of at its bottom. At its
  default spot the count-up chip covers the clock's first digit until it is dragged away (the
  owner's choice). NL-01 names the middle; NL-04's drag now drops the chip on the status line
  rather than the bottom right, where the line no longer is. Nothing reaching the video changed,
  so no Zoom run: `e2e/zoom.new-look.spec.js` "the clock and its status line sit in the middle of
  the preview, idle and running" and "over the status line at the right of the preview the chip's
  buttons still take clicks and stay in the panel" stand in.
- Reviewed against the #160 implementation: `b/ProChip.jsx` is gone and `NewLookShell.jsx`
  mounts the classic `Footer.jsx` with `look="new"`; the Feedback menu opens above its column and
  closes on Escape, a press elsewhere or a choice. NL-01, NL-11, NL-17 and NL-23 (the coffee
  step, NL-22 before the merge with `dev`) already describe it; no other step moves.
- Reviewed against the #167 implementation: the Pro sheet's code field now reads "Already on Pro
  with your club?" (its accessible name still starts "Already on Pro through your club?"), the
  joined sheet reads "You're on Pro through <club>" with Leave behind an in-sheet confirm, and
  guests are asked to sign in or approve before a code is sent ([club-membership](club-membership.md)).
  NL-17 already says so; no step moves.
- Today's panel with `new_look` off: the other specs, run with FLAGS_FORCE "1,new_look=0".
- The Speaker options value showing the same in the old look and on the web (#168 AC-4): one
  device's looks share `localStorage`, proven in `e2e/zoom.new-look.speakers.spec.js`; another
  device gets both keys through profile sync (`profileMerge.test.js`). Checking it here would need
  a redeploy with FLAGS_FORCE "1,new_look=0" or a web sign-in.
- Audio of the sounds: timer-sounds.
- The break music line under the card (`BreakMusicRow`, board B-T13) naming the track a
  shuffle is on and its Next button (feat/sounds-voice-music): timer-sounds TS-14, and
  `e2e/zoom.timer-sounds.spec.js` ("design B says which track a shuffled break is playing")
  in Chromium and WebKit. Since 88a22bb the line is a "Break music" caption over the track's
  name in full, because at Zoom's ~362 pt the one-line "Break music is playing: …" hid the name
  (TS-14, 2026-12-07); the Playwright test runs at 362 px and checks that the name does not
  overflow. Reviewed: no NL step moves; NL-09's note gains "Voice on".
- The connection and club-renewal banners: unchanged by design B (they already sit at the top
  as the boards draw them); connection-notice and club-renewal-reminder cover them.
- Dragging agenda rows: the same dnd-kit sorting as today's tab, covered by the e2e and unit tests.
- The club badge on the full-screen stage: sized against the 16:9 card band and kept clear of
  the controls by `stageBadgeLayout` (#165), the same code under both looks. See
  [stage-club-badge](stage-club-badge.md). Reviewed against the dev merge that brought #165 in
  (9cb4e5f): design B's `TimerStage.jsx` change is only the share button's wording, so no step
  here moves.
- Meeting polls (#80), merged with dev in afe007d: at the merge design B had no POLL tab or vote
  banner (`App.jsx` mounted them in the classic shell only); the review fixes added both (below).
  `b/TimerTab.jsx` passes the poll winners to the stage, which stays empty here because only
  the POLL tab can put winners up. Reviewed: no step moves.
- Meeting polls (#80): with `polls` on, design B's top row gains a fourth tab, Poll, and the
  "Vote now" banner shows under it (`TopBar.jsx`, `NewLookShell.jsx`). With `polls` off, the row
  is exactly as before. NL-01 now expects the fourth tab, since its FLAGS_FORCE turns `polls`
  on; voting from design B is run in [meeting-polls](meeting-polls.md) MP-20.
- AI import's free-plan lock, its limits and what the Worker does with a read (#111):
  [agenda-import](agenda-import.md) IM-12 and its Not covered. The Upgrade sheet's list gains
  "AI reads any agenda: paste it, or upload a photo or a file" while `agenda_ai` is on
  (`UpgradeModal.jsx`); NL-17 does not list the sheet's lines, so it is unchanged.
- The paste sheet and the Upgrade dialog (#111 review fixes, `AgendaTabB.jsx`, `Sheet.jsx`): the
  sheet is not drawn while the Upgrade dialog it opened is up, and comes back with its text
  when that closes, so Escape in the dialog cannot close the sheet underneath; and the sheet's
  Tab loop no longer counts a hidden file input as its last control (the Cards sheet has one
  too). Unit tests in `Sheet.test.jsx` and `AgendaReport.test.jsx`. NL-24 does not open the
  Upgrade dialog (its device is on Pro); NL-17's free half would. Not rerun.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Copy in Zoom (`fix/zoom-copy-native`): every Copy button that copies text now copies the way
  Ctrl+C does, falling back to `navigator.clipboard`, then to the selected text (Copy image
  still tries the clipboard, then downloads: the command copies text only). NL-14 checks it
  in the real client. NL-15's Copy link uses the same helper (`useReportView.js`) and is not
  clicked in a run; `e2e/zoom.copy.spec.js` copies the report in both looks and a poll's link,
  with `navigator.clipboard` refusing as Zoom's does, in Chromium and WebKit.
