---
id: agenda-import
title: Agenda import in the Zoom client, one paste box, exact role names, and for Pro an AI read and an upload
status: stale
covers:
  - packages/shared/simpleFormatParser.js
  - packages/shared/easySpeakParser.js
  - packages/shared/agendaImport.js
  - packages/ui/AgendaImport.jsx
  - apps/zoom-app/src/context/TimerContext.jsx
  - apps/zoom-app/src/components/AgendaTab.jsx
  - apps/zoom-app/src/hooks/useAgendaEditor.js
  - apps/zoom-app/src/hooks/useAgendaAi.js
  - worker/agenda-import.js
automated:
  - packages/shared/__tests__/simpleFormatParser.test.js
  - packages/shared/__tests__/easySpeakParser.test.js
  - packages/shared/__tests__/agendaImport.test.js
  - packages/ui/AgendaImport.test.jsx
  - apps/zoom-app/src/context/TimerContext.test.jsx
  - apps/zoom-app/src/components/AgendaTab.test.jsx
  - worker/agenda-import.test.js
  - e2e/zoom.timer-flow.spec.js
  - e2e/zoom.agenda-import.spec.js
needs:
  - dev deployed
  - camera on, in a meeting
  - club presets not live on this device (not in a club, or "Mine" in Edit Timing Rules)
  - no custom role on the device shares a name with a role or bracket text below (note the device's custom roles in the run log; leave the rest, they are the user's own list)
  - built-in roles not hidden on this device (Standard Speech, Ice Breaker and Table Topics Speech in the role dropdown); a hidden one is highlighted as "not one of your roles" in IM-02, IM-05 and IM-06. Then IM-03, IM-05 and IM-06 use a listed role with the same thresholds where possible in its place (see the 2026-11-13 run under IM-06)
  - IM-14 adds two roles, `Grammarian` and `Joke Master`, and removes them again. If the device already
    has a role of either name, use it as it is, note its thresholds in the run log, and leave it in place
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
  - IM-09 to IM-11 and IM-13 (AI import, #111) need `agenda_ai` and `pro` on (FLAGS_FORCE "1,new_look=0"),
    a device on Pro (club Pro counts), and the dev Worker's `AI` binding (in wrangler.jsonc since #111);
    IM-08 needs `agenda_ai` off ("1,new_look=0,agenda_ai=0", or "0"); IM-12 needs a free Zoom account
  - the sample agenda in `e2e/zoom-client/fixtures/agenda-import/` (`agenda.txt`, `agenda.pdf`,
    `agenda.docx`, `agenda.png`, all made from `agenda.html`; the names in it are invented)
  - `agenda.txt` has curly quotes and dashes: put it on the clipboard with a UTF-8 locale
    (`LC_ALL=en_US.UTF-8 pbcopy < agenda.txt`); under the C locale they reach the box as mojibake
verified_at: 8ca49d0
verified_on: 2026-11-30 (Zoom 7.2.5, macOS 26.7.2, dev with FLAGS_FORCE "1,new_look=0"; IM-08 on "1,new_look=0,agenda_ai=0")
---

# Agenda import in the Zoom client: one paste box, exact role names, and for Pro an AI read and an upload

Added for #77 (PR #93), rewritten for #91, widened for #111. Agenda → Import Text opens one
text box with no format tabs: the app works out whether the text is an EasySpeak agenda or
"Name (Role)" lines (IM-07, IM-02). For "Name (Role)" it reads the role
from the last `(...)` group. It takes the role only when the text names one of the roles in the
role dropdown (same words; case, spacing and punctuation ignored). Every other row is
highlighted on the Agenda tab with a "Pick a role" list, and is not timed until a role is
picked. An EasySpeak row follows the same rule: it takes the device's own role with the name
the agenda uses ("Grammarian"), else the built-in role it maps to while the device still has
it, else none, and is then highlighted in the agenda's words (IM-07, IM-14). The parsers are
unit-tested. This spec proves the deployed Zoom build does the same with
text pasted into the real webview, and that an imported or picked role drives the video with
its own thresholds. For Pro (#111, behind `agenda_ai`) a text in no known format is read by an
AI model, and a PDF, a Word file or a picture can be uploaded; what it finds is listed for
review and added only on confirm (IM-09 to IM-11, IM-13). A free plan sees those controls
locked (IM-12), and nothing of them shows while `agenda_ai` is off (IM-08). The Live tab's own ways onto the agenda (its suggestions, the Full-Screen
Timer's speaker list, the auto-advance after FINISH) refuse a highlighted row too; that is
[timer-core](timer-core.md) TC-13.

## Purpose
Catches an import that guesses: a row that silently lands on a near-miss custom role, a keyword
role, a hidden built-in or Standard Speech (5/6/7 min). The club then sees the card change at
the wrong time on real video. It also catches a paste that does not reach the Zoom webview's
textarea, and a highlighted row that still opens in the Live tab. For #111 it catches a paste
read as the wrong format, an upload control that opens no file dialog inside Zoom's embedded
browser, a file that never reaches the Worker from the `zoom.` host, a model that answers
nothing usable in production conditions, and AI rows that land in the agenda before the user
confirmed them.

## Steps

### IM-01 · auto · Custom roles saved in Edit Rules
Do: Live tab → "Edit timing rules" → "Add role" three times, then Save Changes:
`Opening` green 0:15 / yellow 0:30 / red 0:45; `Closing Remarks` 1:00 / 1:30 / 2:00;
`Hand over` 0:30 / 0:45 / 1:00.
Expect: the Live tab role dropdown lists the three after the built-ins, in that order.
Evidence: page script: `localStorage.toastmaster_role_order` is
`["Opening","Closing Remarks","Hand over"]`, and `toastmaster_role_rules.Opening` has
`green: 15, yellow: 30, red: 45` (seconds).

### IM-02 · auto · A "Name (Role)" paste lands each line on the right role
Do: Agenda tab → Import Text. The dialog has one text box and no format tabs (#111).
Put these six lines on the clipboard with `pbcopy` (`cliclick t:` cannot type newlines). Click
the textarea, paste with ⌘V, then press Import.
```
Cam-Ly - Opening (Opening)
Dominique - General Evaluation (Closing)
Yu (Closing Remarks - 2 min)
Sam - Introduce Speakers (hand over)
Bob (Ice Breaker)
Lee (Moment of Reflection)
```
Expect: before Import, the line under the box reads "Found 6 speakers, one per line. 3 need a
role: you pick it after import." Then: toast "Imported 6 speaker(s). 3 need a role". A red banner above the list reads "3 rows
need a role". The agenda shows these rows in this order (the "#77–#90" column is the guess the
app used to make, so a row showing that role is the bug):

| Row name | Role line | Highlighted | Why | #77–#90 |
|---|---|---|---|---|
| Cam-Ly - Opening | (Opening) | no | exact match | Opening |
| Dominique - General Evaluation | (Closing) is not one of your roles | yes | `Closing` is not a role | Closing Remarks |
| Yu | (Closing Remarks - 2 min) is not one of your roles | yes | extra words | Closing Remarks |
| Sam - Introduce Speakers | (Hand over) | no | case ignored | Hand over |
| Bob | (Ice Breaker) | no | built-in, listed | Ice Breaker |
| Lee | (Moment of Reflection) is not one of your roles | yes | no keyword guessing | Short Roles |

Each highlighted row is red, has a red bar on the left, and has a "Pick a role…" list under the
role line.
Evidence: page script: `toastmaster_agenda` has six items with those `name` values; the three
matched items have `role` Opening / Hand over / Ice Breaker and `rules` equal to that role's
entry in `toastmaster_role_rules`; the three others have `role` `Closing`,
`Closing Remarks - 2 min`, `Moment of Reflection` and no `rules`. In PostHog, the
`agenda_imported` event from this device has `import_type: "bulk"`, `items_count: 6`,
`custom_role_count: 2` and `needs_role_count: 3`. If the webview inspector is off, the
on-screen rows and PostHog stand in for the page script.

### IM-03 · auto · An imported custom role drives the video colours
Do: Agenda tab → in the "Dominique - General Evaluation" and "Yu" rows pick "Closing Remarks"
and in the "Lee" row pick "Short Roles" from the "Pick a role…" list (the banner goes once all
three are picked; IM-06 checks the pick itself). Then click the "Cam-Ly - Opening" row (it
opens the Live tab with that speaker).
Check that the role dropdown shows "Opening". Then press Start with the camera on and run
`capture-timeline.sh` with shots at about `8:blue 20:green 36:yellow 50:red`.
Expect: no colour before 0:15, then green from 0:15, yellow from 0:30 and red from 0:45.
These are Opening's thresholds. Standard Speech would stay uncoloured for the first 5:00.
Evidence: timeline shots with timestamps. The debug log shows one `setVirtualBackground`
call per colour change.
Reviewed against #88 (2026-11-01): the tick now rounds down to the tenth and duplicate pushes
join; the thresholds and one call per change above still hold. Not rerun.

### IM-04 · auto · Cleanup
Do: Finish the speech (answer Zoom's reset prompt and the PostHog survey, as the skill
describes). In the Agenda tab, press Clear All and confirm. In Edit timing rules, remove the
three roles from IM-01 and press Save Changes.
Expect: the agenda is empty and the dropdown has no custom roles. Other specs see a clean
device.
Evidence: page script: `toastmaster_agenda` is empty or absent, and
`toastmaster_role_order` is `[]`.

### IM-05 · auto · A built-in role in the brackets beats a keyword in the name
Do: first run IM-04 (clean device). Agenda tab → Import Text. Put these two
lines on the clipboard with `pbcopy`, click the textarea, paste with ⌘V, press Import.
```
Tim Timer (Standard Speech)
Dominique - General Evaluation (Table Topics)
```
Expect: toast "Imported 2 speaker(s). 1 needs a role". Row "Tim Timer" shows (Standard Speech),
not Short Roles from "Timer" in the name. Row "Dominique - General Evaluation" is highlighted
with "(Table Topics) is not one of your roles", not General Evaluation from the name. Click
"Tim Timer": the Live tab role dropdown shows Standard Speech and the timing rules read
Green: 5 minutes, Yellow: 6 minutes, Red: 7 minutes (not Short Roles' 1 / 1:30 / 2).
Evidence: page script: `toastmaster_agenda` items are `Tim Timer` / `Standard Speech` and
`Dominique - General Evaluation` / `Table Topics` with no `rules`. Screenshot of the
highlighted row and of the Live tab rules line.
Then Clear All in the Agenda tab.
Run 2026-11-11 (0ba1f1c, before #91): the import half passed on the real client with the old
expectation (Dominique → Table Topics). The Live-tab half could not be checked: that device hid
the built-in roles. See the `needs` line.

### IM-06 · auto · A row that needs a role is picked by hand, then times with that role (#91)
Do: first run IM-04 (clean device). Agenda tab → Import Text. Put these
three lines on the clipboard with `pbcopy`, click the textarea, paste with ⌘V, press Import.
```
David Kim (Table Topics Speech)
Alex (Table Topics)
Bob
```
Then: click the "Alex" row. Then pick "Table Topics Speech" in Alex's "Pick a role…" list and
"Short Roles" in Bob's. Then click "David Kim", press Start with the camera on, and run
`capture-timeline.sh` with shots at about `50:blue 65:green 95:yellow`. Finish the speech.
Expect:
- After Import: toast "Imported 3 speaker(s). 2 need a role"; banner "2 rows need a role".
  "David Kim" shows (Table Topics Speech), not highlighted. "Alex" is highlighted with
  "(Table Topics) is not one of your roles"; "Bob" with "No role given".
- Clicking "Alex": the Agenda tab stays open and a toast reads "Pick a role for Alex first".
- After the two picks: no row is highlighted and the banner is gone. "Alex" shows
  (Table Topics Speech) and "Bob" (Short Roles).
- "David Kim" in the Live tab: role dropdown Table Topics Speech, rules line "Green: 1 minute,
  Yellow: 1 min 30 sec, Red: 2 minutes". START runs with no "Please set timing rules first"
  toast. No colour before 1:00, green from 1:00, yellow from 1:30.
Evidence: screenshots of the highlighted rows, the toast after clicking Alex, and the cleared
list; timeline shots with timestamps. Page script (or on-screen rows if the inspector is off):
`toastmaster_agenda` has Alex as `Table Topics Speech` with `rules` 60/90/120 and Bob as
`Short Roles` with 30/45/60. PostHog from this device: `agenda_imported` with
`items_count: 3`, `needs_role_count: 2`, and two `agenda_role_picked` events with
`is_custom: false`.
Then Clear All in the Agenda tab.
Run 2026-11-13 (b029a29, dev a249d5d7): passed. The device ran its own copy of Claude Test
Club's list (17 custom roles, every built-in hidden), so: IM-02 flagged Bob's hidden
"(Ice Breaker)" too ("4 need a role", `needs_role_count: 4`); IM-03 picked 1min Role for Lee
and 1-2min Role for Bob; IM-05 used "Tim Timer (Tech Tip)" (Live tab: Tech Tip, 3/4/5 min);
IM-06 used "David Kim (1-2min Role)" (1:00/1:30/2:00) and picked 1-2min Role for Alex and
1min Role for Bob, so `agenda_role_picked` carried `is_custom: true`. Inspector off: on-screen
rows stood in for the page script. Log: test-runs/2026-11-13-91-zoom-specs/run.md.
Run 2026-11-16 (claude/redesign-b-p3 7e05b9a with #145 merged locally; FLAGS_FORCE "1,new_look=0"): IM-01…IM-06 passed on today's panel
with the 11-13 substitutions (the device still runs its copy of the club list, built-ins
hidden). Lines were typed with `cliclick`, not pasted, to leave the clipboard alone.
Log: test-runs/2026-11-16-design-b-new-look-2/run.md.

### IM-07 · auto · An EasySpeak agenda is read in the same box (#111)
Do: first run IM-04 (clean device). Agenda tab → Import Text. Put `demo-agenda-easyspeak.txt`
(repo root) on the clipboard with `pbcopy`, click the text box, paste with ⌘V, then press Import.
Expect: no format had to be picked. Before Import, the line under the box reads "EasySpeak
agenda: 9 speakers found." Then: toast "Imported 9 speaker(s)" and nine rows in this order:
Priya Sharma (Short Roles - Grammarian), Sarah Chen (Ice Breaker), James Wilson and Maria
Garcia (Standard Speech), Emily Brown, Alex Thompson and Natalie Foster (Speech Evaluation),
Michael Lee (General Evaluation), Jordan Blake (Short Roles - Ah Counter).
No row for the Toastmaster, Chairperson, Timer, Table Topics Master or Sergeant at Arms.
A row takes one of this device's roles or none, so on a device whose role list hides the
built-ins (see `needs`) the roles differ and the rest holds: the nine names, their order and
the count. There, a row is ready only when the device has a role of its own with the name the
agenda uses (a role named Grammarian, General Evaluator or Ah Counter; "1st Speaker" is not a
role named Speaker). Every other row is highlighted in the agenda's words: "(2nd Speaker) is
not one of your roles", "(Ah Counter) is not one of your roles", and for Sarah Chen
"(1st Speaker - Ice Breaker) is not one of your roles". With K rows highlighted, the line
under the box ends "K need a role: you pick it after import.", the toast reads "Imported 9
speaker(s). K need a role" and the banner "K rows need a role".
Evidence: page script: `toastmaster_agenda` has those nine `name` values. PostHog
`agenda_imported` from this device with `import_type: "easyspeak"`, `items_count: 9` and
`needs_role_count` equal to the number of highlighted rows.
Then Clear All in the Agenda tab.

### IM-08 · auto · A format it does not know adds nothing, and each line can still be added (#111)
Do: deploy with `agenda_ai` off (see `needs`). Agenda tab → Import Text. Paste
`fixtures/agenda-import/agenda.txt` (`pbcopy`, ⌘V). Then press "Add each line as a speaker".
Expect: after the paste, the line under the box reads "We don't recognise this format." and
Import is greyed out. The dialog shows no "Read with AI", no "Upload a photo or file" and no
"See Pro". An amber note offers "Add each line as a speaker". Nothing is in the agenda yet.
After the press: toast "Imported 22 speaker(s). 22 need a role" and 22 highlighted rows, one
per line of the file.
Evidence: screenshot of the dialog; page script: `toastmaster_agenda` is empty or absent
before the press and has 22 items after. The request log has no `POST /api/agenda/import`.
Then Clear All in the Agenda tab.

### IM-09 · auto · Pro: a text no format matched is read by AI and added only on confirm (#111)
Do: deploy with `agenda_ai` and `pro` on, on a Pro device (see `needs`). First run IM-04.
Agenda tab → Import Text. Paste `fixtures/agenda-import/agenda.txt`. Press "Read with AI".
When the list appears, press "Add N speakers" (N as shown).
Expect: after the paste, "We don't recognise this format.", the main button reads "Read with
AI", and "Upload a photo or file" with a PRO tag sits under it. After the press: "Reading your
agenda…" for a few seconds (3 to 18 s on 2026-11-30, usually about 5; past 20 s the Worker
stops waiting for Workers AI and asks OpenRouter, so a slow read can take about 25 s and
comes back with `provider: "openrouter"`), then "AI found N speakers. Check the
list, then add it." with a list. The list has, each on its own row with the right name:
Amara Nwosu, Dmitri Volkov and Priyanka Rao (the three speeches), Sofia Marchetti, Kwame
Mensah and Ingrid Halvorsen (their evaluators), and Beatrice Dubois (General Evaluator). It
has no row for Helen Okafor as Toastmaster, Marcus Bell, Joon-ho Park or Yuki Tanaka (the
roles the timer does not time). Short-role rows (Tomas Lindqvist, Lucas Ferreira) may or may
not be there: a model's answer varies, so note what it listed. Each row shows one of this
device's roles, or is red with the slot as written. The Agenda tab behind the dialog is still
empty. After "Add N speakers": toast "Imported N speaker(s)" (with "K need a role" when rows
were red) and N rows in the agenda.
Evidence: screenshots of the list and of the agenda. Request log: one `POST
/api/agenda/import` → 200 from the `zoom.` host. PostHog from this device: `agenda_imported`
with `import_type: "ai"`, `source: "paste"`, `items_count: N` and `provider` (`workers-ai`
normally, `openrouter` when Workers AI was out). Page script: `toastmaster_agenda` empty or
absent before the confirm, N items after. With the webview inspector on, the request's JSON
carries `roleTimes` beside `roles`: each listed role's green, yellow and red in seconds, with
no entry for Take a Break (since 7ec6ec8).
Then Clear All in the Agenda tab.

### IM-10 · auto · Pro: the upload opens the system file dialog, and a PDF is read (#111)
Do: same deploy and device as IM-09. Agenda tab → Import Text → "Upload a photo or file".
In the macOS file dialog press ⌘⇧G, type the path of `fixtures/agenda-import/agenda.pdf`,
Return, then Open (the Open button has at times needed a second click in this client). When the list
appears, press "Add N speakers".
Expect: the system file dialog opens over the Zoom window. After Open: "Reading agenda.pdf…",
then "AI found N speakers in agenda.pdf." with the same people as IM-09. After the confirm,
N rows in the agenda.
Evidence: screenshot of the file dialog over Zoom, and of the list. Request log: one `POST
/api/agenda/import` → 200. PostHog `agenda_imported` with `import_type: "ai"`, `source:
"file"`.
Repeat once with `agenda.docx` if time allows (same expectation), then Clear All.

### IM-11 · auto · Pro: a picture of the agenda is read, with a caution to check the rows (#111)
Do: same deploy and device. Agenda tab → Import Text → "Upload a photo or file" → pick
`fixtures/agenda-import/agenda.png` in the file dialog as in IM-10.
Expect: "Reading agenda.png…", then the list, with an amber line above it: "Read from a
picture: check that each name sits beside the right role." The speeches, their evaluators and
the General Evaluator are there with the right names, as in IM-09 (the picture is a clean
screenshot; see Not covered for photographs). Press Back: the dialog returns to the text box
and the agenda is unchanged.
Evidence: screenshot of the list. Request log: one `POST /api/agenda/import` → 200. The
picture is taller than wide, so the request carries two `file` parts (the two bands it was
cut into): with the webview inspector on, the request's form data shows `agenda-1.jpg` and
`agenda-2.jpg`; with it off, the list itself is the evidence.

### IM-12 · human · A free plan sees the AI read and the upload locked (#111)
Do: on a Zoom account with no Pro and in no Pro club, with `agenda_ai` and `pro` on: Agenda
tab → Import Text, paste `fixtures/agenda-import/agenda.txt`. Press "See Pro", close the
Upgrade dialog, then press "Upload a photo or file".
Expect: no "Read with AI"; Import is greyed out; the amber note reads "With Pro, AI reads any
agenda, and photos and files too. See Pro" and still offers "Add each line as a speaker". The
upload button shows a lock and a PRO tag. "See Pro" and the upload button both open the
Upgrade dialog, whose list includes "AI reads any agenda: paste it, or upload a photo or a
file". No file dialog opens.
Evidence: screenshots. The request log has no `POST /api/agenda/import`.
Human because it needs a second, free Zoom account signed in (the test device is on club Pro).

### IM-13 · auto · Pro: a screenshot pasted into the box is read as a picture (#111)
Do: same deploy and device as IM-09. Put `fixtures/agenda-import/agenda.png` on the clipboard
as an image (`osascript -e 'set the clipboard to (read (POSIX file "<path>") as «class PNGf»)'`).
Agenda tab → Import Text, click the text box, press ⌘V.
Expect: nothing is typed into the box. "Reading image.png…" (the name Zoom's webview gives a
pasted picture), then "AI found N speakers in image.png." and the list with the caution line,
as in IM-11.
Evidence: screenshot of the list. Request log: one `POST /api/agenda/import` → 200.
This replaces whatever was on the clipboard: say so before running it.

Run 2026-11-30 (feat/111-agenda-import 8ca49d0, dev a7c62fb3; FLAGS_FORCE "1,new_look=0", then
"1,new_look=0,agenda_ai=0" for IM-08): the first run on the one-box dialog. IM-01 to IM-11,
IM-13 and IM-08 passed; IM-12 not run (human). A run earlier that day was blocked before the
first click by a locked screen. The device still ran its copy of the club list with the
built-ins hidden, so the 11-13 substitutions applied and IM-07's seven rows were all
highlighted (Priya's reads "(Short Roles) is not one of your roles"; the toast still reads
"Imported 7 speaker(s)", the banner says "7 rows need a role"). The reads: IM-09 gave 10 rows
in 6.9 s, the PDF 10 in 4.7 s, the Word file 10 in 6.0 s, the picture 11 in 6.5 s (the
eleventh was "Helen Okafor · Guest & Awards · Awards and close": the device has that role).
IM-13's read waited out Workers AI's 20 s and was answered by OpenRouter (23.5 s, the same 11
people, `provider: "openrouter"`). The Open button took the first click each time. All eight
requests came from the `zoom.` host → 200. PostHog showed `agenda_imported` (bulk, easyspeak,
ai with `source` paste and file) and the Worker's `agenda_ai_read`. Inspector off: on-screen
rows, the request log and PostHog stood in for page scripts, and the picture request's two
parts were not read. Log: test-runs/2026-11-30-111-agenda-import-zoom/run.md.

Stale since 2026-12-01 (7ec6ec8, #111): a read now also sends each listed role's green,
yellow and red times, and Workers AI's model sees them beside the role ("1min Role (runs 30
sec to 1 min)"), so it can choose between roles by the length the agenda gives a slot. The
OpenRouter fallback still reads by names. No step's Do moves, and each Expect still holds
(every row shows one of the device's roles, or is red). What a rerun will see differently from
the 11-30 run on that device: the one-minute reports on "1min Role" where they were on
"1-2min Role", an evaluator on whichever evaluation role is nearest its 2-3 minutes, and a
text or PDF read listing the "Awards and close" row that only the pictures had. Measured
against the real models on a remote preview of the dev Worker (2026-12-01, five reads each
way), not in the Zoom client: the owner put the Zoom rerun off. IM-09 to IM-11 and IM-13 are
due a rerun on it before release.

Run 2026-12-01 (fix/easyspeak-import-roles 88a2845, dev bbefa644; FLAGS_FORCE "0" as
committed): IM-04, IM-07 and IM-14 only, all passed. The device still hid every built-in and
had 17 roles of its own, none named as the agenda names a role, so IM-07's nine rows were all
highlighted in the agenda's words ("(Grammarian)", "(1st Speaker - Ice Breaker)", "(2nd
Speaker)" … "(General Evaluator)", "(Ah Counter)"), and the line under the box, the toast and
the banner each said nine need a role. IM-14: Priya Sharma on the added Grammarian, Sam Lee on
the added Joke Master, no row for the Word of the Day, and Sarah Chen highlighted as "(1st
Speaker)", so "3 speakers found. 1 needs a role"; the Live tab read "Green: 15 seconds,
Yellow: 30 seconds, Red: 45 seconds". A highlighted row refused the timer ("Pick a role for
Sarah Chen first"). PostHog was not read: the dev build came from a worktree checkout and
carried no PostHog key. Inspector off: on-screen rows stood in for page scripts. The other
steps were not rerun, so the spec stays stale for #111's reads (above).
Log: test-runs/2026-12-01-easyspeak-import-roles/run.md.

### IM-14 · auto · An EasySpeak row lands on the device's own role of that name
Do: first run IM-04 (clean device). Live tab → "Edit timing rules" → "Add role" twice, then
Save Changes: `Grammarian` green 0:15 / yellow 0:30 / red 0:45; `Joke Master` 1:00 / 1:30 /
2:00. Agenda tab → Import Text. Put these four lines on the clipboard with real tabs between
role and name (`printf '1st Speaker\tSarah Chen\nGrammarian\tPriya Sharma\nJoke Master\tSam Lee\nWord of the Day\tLee Wong\n' | pbcopy`),
click the text box, paste with ⌘V, press Import. Then click the "Priya Sharma" row.
```
1st Speaker<TAB>Sarah Chen
Grammarian<TAB>Priya Sharma
Joke Master<TAB>Sam Lee
Word of the Day<TAB>Lee Wong
```
Expect: the line under the box reads "EasySpeak agenda: 3 speakers found." and the toast
"Imported 3 speaker(s)". Three rows: Sarah Chen (Standard Speech), Priya Sharma (Grammarian)
and Sam Lee (Joke Master). Priya's row does not read (Short Roles - Grammarian): the device's
own Grammarian wins over the built-in. Sam Lee is read although the parser has no word for
"Joke Master", because the device has a role of that name. Lee Wong has no row: no role of the
device is named "Word of the Day". On a device with Standard Speech hidden, Sarah Chen's row is
highlighted with "(1st Speaker) is not one of your roles", and the line and the toast add "1
needs a role". Clicking "Priya Sharma" opens the Live tab with the role dropdown on Grammarian
and the rules line "Green: 15 seconds, Yellow: 30 seconds, Red: 45 seconds" (Short Roles
would read 30 seconds, 45 seconds, 1 minute).
Evidence: screenshots of the rows and of the Live tab rules line. Page script (or the
on-screen rows with the inspector off): `toastmaster_agenda` has three items, Priya Sharma as
`Grammarian` with `rules.green` 15 and Sam Lee as `Joke Master`. PostHog `agenda_imported`
with `import_type: "easyspeak"`, `items_count: 3`, `custom_role_count: 2`.
Then Clear All in the Agenda tab, remove the two roles in Edit timing rules (each Remove
applies at once) and clear the name left in the Live tab's name field. IM-03 already times an
imported role of the device's own on real video, so this step does not start the timer.

## Not covered
- Custom roles that come from Club Pro presets, or from older saved rules with no role
  order. The PR now covers these too (`customRoleNames` comes from the dropdown, not from
  `customRoleOrder`). Unit test: `TimerContext.test.jsx` "imports a custom role whose rules
  were saved without a role order". A real-client step belongs in `pro-club` once that spec
  is migrated.
- What counts as the same name (case, spacing, punctuation, word order), a hidden built-in or
  deleted custom role in brackets, rows saved before #91 as `Table Topics`, and the Edit
  modal's "Pick a role…" start. Unit tests in `simpleFormatParser.test.js`,
  `TimerContext.test.jsx` and `AgendaTab.test.jsx` cover these; the client adds nothing.
- EasySpeak's reading itself: which row is a role row in both "show speech details" modes,
  which built-in each maps to, and every case of the role a row gets from the device's list
  (its own role of that name first, same words and nothing looser; the built-in next; none
  when an Ice Breaker would have to be timed as a Standard Speech; a role the parser has no
  word for read only by a role the user added). Unit tests in `easySpeakParser.test.js`,
  `agendaImport.test.js` and `TimerContext.test.jsx`; `e2e/zoom.agenda-import.spec.js` runs a
  device with no built-in role left in a plain browser. IM-07 and IM-14 prove the paste and the
  device's real role list in the client.
- Roles EasySpeak import still leaves out or reads wrongly. The five the timer skips
  (Toastmaster, Chairperson, Timer, Table Topics Master, Sergeant at Arms) stay out even when
  the device has a role of that name. A role with nobody in it yet, pasted with the role on
  one line and the name on the next, still takes the line below it as its name when the parser
  cannot know that line for a role: a role it has no word for on a device with no role of that
  name ("Jokemaster"), or a role it knows, worded another way ("Sergeant-at-Arms",
  "Grammarian:"). Both are older than this spec; no step covers them.
- "Moment of Humor", and a role with nobody in it yet (87ccc2e, 2026-12-01). The American
  spelling is read now, as "Moment of Humour" always was. A role with nobody in it, pasted
  with the role on one line and the name on the next, no longer takes the role line below it
  as its name: not when that whole line is a role the parser knows (with or without a number
  in front) or one of the device's own roles. A word in the line is not enough, so "Tim Timer"
  is still a name. Two such roles in a row are read right too, which the tab-separated form
  got wrong (an empty name cell leaves the role alone on its line). Unit tests in
  `easySpeakParser.test.js`. Reviewed against 87ccc2e: no step pastes "Moment of Humor" or a
  role with nobody in it (IM-07's file and IM-14's four rows have a name on every row), and
  the parser reads every text a step pastes as it did before, on a device with the built-in
  roles and on one without. No step's Do or Expect moves. Not rerun.
- Which format a text is taken for (#111): `agendaImport.test.js` covers the rules. EasySpeak
  is known by its own header, by one "1st Speaker" row, or by its other role rows in numbers;
  a club's own "Speaker 1 <tab> Bob" table, a schedule whose lines end in "(5-7 min)" and a
  paste EasySpeak can read nobody from are all left unrecognised, with the same ways out as
  IM-08 and IM-09. The client adds nothing to that.
- A file is matched more strictly than a paste (#111), because nobody sees its text: only
  EasySpeak's own header, or "Name (Role)" lines where most roles are the user's, count;
  everything else goes to the model. When a format did read a file, its list offers "Read it
  with AI" and sends the same file again. Unit tests and `e2e/zoom.agenda-import.spec.js`; the
  fixture files here are in no known format, so IM-10 and IM-11 always reach the model.
- What the Worker does with a read (#111): the session, flag and Pro checks, the 6-a-minute
  limit and the daily count of about 50 (kept in KV, so approximate: a burst can pass more),
  the file types, the document converter, the format match on a file's text, Workers AI and
  the OpenRouter fallback, and that nothing of an agenda is stored or logged. All in
  `worker/agenda-import.test.js`. The fallback ran against the real service
  once, on a remote preview with Workers AI forced to fail (2026-11-30: text by
  `baidu/ernie-5.5-flash-preview:free`, a picture by `nvidia/nemotron-3.5-super-vl:free`), and
  once unforced in the real client the same day (IM-13's read, see the run note under it).
- The roles' times in a read (#111, 7ec6ec8): which are sent (`agendaReadRoleTimes`: every
  listed role but Custom and Take a Break), which the Worker keeps (`cleanRoleTimes`: three
  rising numbers for a listed role), how the prompt words them, and that the fallback models do
  not get them. Unit tests in `agendaImport.test.js` and `worker/agenda-import.test.js`;
  `e2e/zoom.agenda-import.spec.js` checks the request the dialog sends. What they do to a
  model's choice was measured on a remote preview with the real models (2026-12-01), same
  agenda, with and without the times: a club's own role list put the three one-minute reports
  on "1min Role" (5 of 5; "1-2min Role" 5 of 5 without); five roles whose names say nothing
  got the role of the right length on 10 of 10 rows (none without); the built-in list read
  the same both ways; the PDF and the picture read as the text did. The free fallback models
  misused the times ("Awards and close" on an evaluation role of the same length, a call to
  order on a one-minute role), which is why they are not sent them.
- How well a model reads a photograph (#111). Measured 2026-11-30 on the fixture: pasted text,
  the PDF, the Word file and a clean screenshot gave the right people. A copy of the page
  photographed at a 3° slant put two names one row off (Gemma 4 26B, Llama 4 Scout and
  Nemotron 3.5 Super VL all did), which is why a picture's list carries the "check each name"
  line. No step asserts a photograph's rows.
- The file dialog on Windows and on the mobile clients (#111). IM-10 proves macOS. Windows
  embeds WebView2 or CEF, where a file input normally works; nobody has run it. The mobile
  clients are unknown.
- A file dragged onto the dialog (#111): `packages/ui/AgendaImport.test.jsx` and, for a real
  drop target, nothing yet. Zoom's panel may not take a drop at all.
- The new look's paste sheet draws the same dialog body: [new-look](new-look.md) NL-13 and NL-24.
- The dialog's own failure paths (#111): a read that fails or throws returns to the text with a
  message and adds nothing; a read that answers after Cancel is dropped; the Worker cuts a body
  off at its size limit; the matcher claims nothing for a line over 2,000 characters. Reviewed
  against 9fed28d and b182db5: unit tests cover them (`AgendaImport.test.jsx`,
  `agenda-import.test.js`, `agendaImport.test.js`), and no step's Do or Expect moves. IM-09's
  happy path is the only read a step makes.
- The fixes from the code review of #111 (2026-11-30): the stricter format rules above; no
  dead end when a format reads nobody; a 402 shows its message and locks the controls without
  opening the Upgrade dialog by itself (IM-12 opens it by a click, as written); a row the
  reader gave no role never borrows one from its wording; one-pass text helpers. Reviewed: no
  step's Do or Expect moves.
- The web app (`apps/web`) runs the same shared parser. Unit tests cover it in
  `apps/web/src/context/TimerContext.test.jsx`, and `e2e/web.agenda-flow.spec.js` runs this
  import (IM-01, IM-02) in a plain browser.
- Adding a speaker from the Live tab (#168, timer-core TC-14). Reviewed against 12c85ee:
  `addToAgenda` gains an `insertAfter` id that only the Live tab's add panel passes; imports and
  the Agenda tab's form still append, so no step here moves. Not rerun.
- Reviewed against #168's verify fixes (review round 1): the speaker controls keep a staged
  edit and the row let go of for a quick timing in the timer context across tab switches, and
  hide "Back to agenda" while a quick timing runs; imports and the Agenda tab's form are
  untouched. Not rerun.
- Reviewed against #168's order fix (be25a33): the timer context also remembers the speakers the
  Live tab added behind a running speech, so the next one goes behind them; imports and the Agenda
  tab's form pass no `insertAfter` and still append. No step here moves. Not rerun.
- FINISH and RESET clearing the current speaker, and an idle speaker taking edited role
  rules (`TimerContext.jsx`, 2026-11-21). Reviewed: it touches `finishCurrentSpeech` and the
  current speaker's rules, not `importBulkSpeakers` or the rows it makes. See
  [timer-core](timer-core.md) TC-15. Not rerun for it.
- RESET letting go of the agenda row and taking the role's current rules (`TimerContext.jsx`
  `releaseSpeaker`, 2026-11-25). Reviewed: it clears `activeSpeakerId` and the current speaker,
  not the rows the import made; no step here presses RESET. See [timer-core](timer-core.md)
  TC-15. Not rerun for it.
