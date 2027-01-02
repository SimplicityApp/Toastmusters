---
id: agenda-import
title: Agenda import in the Zoom client, one paste box and one reader, roles by their own names, and for Pro an AI read and an upload
status: stale
covers:
  - packages/shared/roleNames.js
  - packages/shared/agendaReader.js
  - packages/shared/agendaImport.js
  - packages/shared/agendaRoles.js
  - packages/ui/AgendaImport.jsx
  - packages/ui/CreateRolesPanel.jsx
  - apps/zoom-app/src/context/TimerContext.jsx
  - apps/zoom-app/src/components/AgendaTab.jsx
  - apps/zoom-app/src/hooks/useAgendaEditor.js
  - apps/zoom-app/src/hooks/useAgendaAi.js
  - worker/agenda-import.js
  - worker/ai-read.js
automated:
  - packages/shared/__tests__/roleNames.test.js
  - packages/shared/__tests__/agendaReader.test.js
  - packages/shared/__tests__/agendaImport.test.js
  - packages/ui/AgendaImport.test.jsx
  - packages/shared/__tests__/agendaRoles.test.js
  - packages/ui/CreateRolesPanel.test.jsx
  - e2e/zoom.create-roles.spec.js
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
  - IM-14 and IM-15 add two roles, `Grammarian` and `Joke Master`, and IM-15 removes them again. If the device
    already has a role of either name, use it as it is, note its thresholds in the run log, and leave it in place
  - no role on the device is named Toastmaster, Timer, 1st Speaker or Word of the Day (IM-07, IM-14 and IM-15
    count on those rows landing on no role; note in the run log if one is)
  - IM-16 to IM-19 (Create these roles, #241) need no flag and no Pro: they also run on "0". They add
    `Grammarian` and `Ah Counter` and remove them at the end; as for IM-14, use a role of either name the
    device already has as it is and note it. IM-18 needs the device in a club whose role list is live
    (FLAGS_FORCE with `pro` on, "Club" in Edit Timing Rules); on a device in no club it is skipped (⏭)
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

# Agenda import in the Zoom client: one paste box and one reader, roles by their own names, and for Pro an AI read and an upload

Added for #77 (PR #93), rewritten for #91, widened for #111, and rewritten again when the two
format parsers became one reader (2026-12-01). Agenda → Import Text opens one text box with no
format tabs, and one reader reads whatever is pasted: a table of roles and names (role and name
in two cells, or the role on one line and the name on the next: IM-07, IM-14), or one speaker
per line with the role in brackets or set off by a dash, a colon or another mark (IM-02, IM-15).
A row gets a role only when the agenda names one of the roles in the role dropdown: the same
letters and digits, whatever the case, the spaces and the marks between them ("Joke Master",
"joke-master", "JOKEMASTER"). Nothing else is mapped onto a role: "1st Speaker" is no role
unless the device has one called that, and a default role is treated like any other. Every
other row is highlighted on the Agenda tab in the agenda's words, with a "Pick a role" list, and
is not timed until a role is picked. A row for a role the timer does not time (Toastmaster,
Chairperson, Timer, Table Topics Master, Sergeant at Arms) lands on the device's role of that
name, or is left out, and the line under the box says how many were. The reader is unit-tested.
This spec proves the deployed Zoom build does the same with text pasted into the real webview,
and that an imported or picked role drives the video with its own thresholds. For Pro (#111,
behind `agenda_ai`) a text the reader cannot tell the rows of is read by an AI model, and a PDF,
a Word file or a picture can be uploaded; what it finds is listed for review and added only on
confirm (IM-09 to IM-11, IM-13). A free plan sees those controls locked (IM-12), and nothing of
them shows while `agenda_ai` is off (IM-08). The Live tab's own ways onto the agenda (its
suggestions, the Full-Screen Timer's speaker list, the auto-advance after FINISH) refuse a
highlighted row too; that is [timer-core](timer-core.md) TC-13.

## Purpose
Catches an import that guesses: a row that silently lands on a near-miss custom role, a keyword
role, a hidden built-in or Standard Speech (5/6/7 min). The club then sees the card change at
the wrong time on real video. It also catches a paste that does not reach the Zoom webview's
textarea, and a highlighted row that still opens in the Live tab. For #111 it catches a paste
whose rows are read wrongly or dropped without a word, an upload control that opens no file dialog inside Zoom's embedded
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
Do: Agenda tab → Import Text. The dialog has one text box and no format tabs (#111). The line
above the box says what it reads: "Paste your agenda: a table of roles and names, or one speaker
per line with the role in brackets or after a dash."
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
Expect: before Import, the line under the box reads "Found 6 speakers. 3 need a role: you pick
it after import." Then: toast "Imported 6 speaker(s). 3 need a role". A red banner above the list reads "3 rows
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
`custom_role_count: 2`, `needs_role_count: 3` and `left_out_count: 0`. If the webview inspector is off, the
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

### IM-07 · auto · A table of roles and names is read in the same box, each row on a role only by that role's name
Do: first run IM-04 (clean device). Agenda tab → Import Text. Put `demo-agenda-easyspeak.txt`
(repo root, a meeting-roles page as EasySpeak prints it) on the clipboard with `pbcopy`, click
the text box, paste with ⌘V, then press Import.
Expect: no format had to be picked. Before Import, the line under the box reads "Found 9
speakers. 9 need a role: you pick it after import. 5 left out: the timer does not time those
roles." Then: toast "Imported 9 speaker(s). 9 need a role", the banner "9 rows need a role",
and nine rows in this order, each highlighted in the agenda's own words: Priya Sharma
"(Grammarian) is not one of your roles", Sarah Chen "(1st Speaker)", James Wilson "(2nd
Speaker)", Maria Garcia "(3rd Speaker)", Emily Brown "(1st Evaluator)", Alex Thompson "(2nd
Evaluator)", Natalie Foster "(3rd Evaluator)", Michael Lee "(General Evaluator)", Jordan Blake
"(Ah Counter)". No row reads Standard Speech, Ice Breaker, Speech Evaluation, General
Evaluation or Short Roles: the agenda uses none of those names, and the reader maps nothing
onto a role (this is the same on a device with the default roles and on one without). No row
for the Toastmaster, Chairperson, Timer, Table Topics Master or Sergeant at Arms: those are
the five left out.
A device that has a role of its own with a name the agenda uses differs in those rows only:
the row is ready, not highlighted, and the counts say so (with a role named Grammarian: "8
need a role"; with one named Timer: ten speakers and "4 left out"). Note the device's roles in
the run log.
Evidence: page script: `toastmaster_agenda` has those nine `name` values, each `role` the
agenda's wording and no `rules`. PostHog `agenda_imported` from this device with
`import_type: "bulk"`, `items_count: 9`, `needs_role_count: 9` and `left_out_count: 5`.
Then Clear All in the Agenda tab.

### IM-08 · auto · A format it does not know adds nothing, and each line can still be added (#111)
Do: deploy with `agenda_ai` off (see `needs`). Agenda tab → Import Text. Paste
`fixtures/agenda-import/agenda.txt` (`pbcopy`, ⌘V). Then press "Add each line as a speaker".
Expect: after the paste, the line under the box reads "We don't recognise this format." and
Import is greyed out. The dialog shows no "Read with AI", no "Upload a photo or file" and no
"See Pro". An amber note reads "Add each line as a speaker, headings too.", with "Add each
line as a speaker" a link. Nothing is in the agenda yet.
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
AI", and the amber note above it reads "Recommended: AI finds speakers and roles." and, on the
next line, "Or add each line as a speaker, headings too." "Upload a photo or file" with a PRO
tag sits under the main button. After the press: "Reading your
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
Expect: no "Read with AI"; Import is greyed out; the amber note reads "With Pro, AI finds
speakers and roles. See Pro" and, on the next line, "Or add each line as a speaker, headings
too." The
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

### IM-14 · auto · A row of a table lands on the device's own role of that name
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
Expect: the line under the box reads "Found 4 speakers. 2 need a role: you pick it after
import." and the toast "Imported 4 speaker(s). 2 need a role". Four rows: Sarah Chen
highlighted with "(1st Speaker) is not one of your roles", Priya Sharma (Grammarian), Sam Lee
(Joke Master), and Lee Wong highlighted with "(Word of the Day) is not one of your roles". The
two rows whose role the device has are ready; the other two are read all the same, in the
agenda's words, and ask for a role. None is put on a default role by a guess. Clicking
"Priya Sharma" opens the Live tab with the role dropdown on Grammarian and the rules line
"Green: 15 seconds, Yellow: 30 seconds, Red: 45 seconds".
Evidence: screenshots of the rows and of the Live tab rules line. Page script (or the
on-screen rows with the inspector off): `toastmaster_agenda` has four items, Priya Sharma as
`Grammarian` with `rules.green` 15 and Sam Lee as `Joke Master`. PostHog `agenda_imported`
with `import_type: "bulk"`, `items_count: 4`, `custom_role_count: 2`, `needs_role_count: 2`.
Then Clear All in the Agenda tab and clear the name left in the Live tab's name field. Keep the
two roles for IM-15. IM-03 already times an imported role of the device's own on real video,
so this step does not start the timer.

### IM-15 · auto · A role is matched however it is spelt and whatever sets it apart, and an untimed role is left out
Do: with the two roles of IM-14 still on the device (`Grammarian`, `Joke Master`): Agenda tab →
Import Text. Put these five lines on the clipboard
(`printf 'Ana - grammarian\nJOKEMASTER: Ben\nCy (Joke+Master)\nRachel (Toastmaster)\nTimer: Sam\n' | pbcopy`),
click the text box, paste with ⌘V, press Import.
```
Ana - grammarian
JOKEMASTER: Ben
Cy (Joke+Master)
Rachel (Toastmaster)
Timer: Sam
```
Expect: the line under the box reads "Found 3 speakers. 2 left out: the timer does not time
those roles." and the toast "Imported 3 speaker(s)". Three rows, none highlighted: Ana
(Grammarian), Ben (Joke Master), Cy (Joke Master). The role is found after a dash, before a
colon and in brackets, and its name is taken in lower case, with no space, and with a plus
sign between its words. No row for Rachel or Sam: the device has no role named Toastmaster or
Timer.
Evidence: screenshot of the dialog with the line under the box, and of the three rows. Page
script (or the on-screen rows with the inspector off): `toastmaster_agenda` has three items
with roles `Grammarian`, `Joke Master`, `Joke Master`, each with `rules`. PostHog
`agenda_imported` with `items_count: 3`, `custom_role_count: 3`, `needs_role_count: 0`,
`left_out_count: 2`.
Then Clear All in the Agenda tab and remove the two roles in Edit timing rules (each Remove
applies at once).

Stale since 2026-12-01 (one reader): the two parsers this spec covered are gone, and one
reader takes their place. IM-02's line under the box loses ", one per line"; IM-07 is rewritten
(the same nine rows, each now asking for a role in the agenda's words, with the five untimed
rows counted); IM-14 is rewritten (the "Word of the Day" row is read now, and "1st Speaker" asks
for a role on every device); IM-15 is new. IM-05, IM-06 and IM-08 to IM-13 read as before.
Not run in the real client, on the owner's call (2026-12-02): the change adds or removes no
Zoom Apps SDK call, and the one Zoom-specific step in the flow, a paste into the webview's text
box, is code it does not touch (IM-07 and IM-14 proved that paste at 88a2845). The moved steps
are checked in a plain browser with the SDK mocked instead: `e2e/zoom.agenda-import.spec.js`
(IM-07's and IM-14's tables, and IM-15's paste, added for this), `e2e/zoom.timer-flow.spec.js`
(IM-02's six lines) and `e2e/zoom.new-look.spec.js` (NL-13). The same pastes were also seen by hand in the web app (the
demo table: "Found 9 speakers. 9 need a role: you pick it after import. 5 left out: the timer
does not time those roles."). `verified_at` stays where it was: the next real-client run of
this spec (the release check lists it) covers IM-02, IM-07, IM-14 and IM-15.

Reviewed 2026-12-02 (fix/pre-master-blockers, lost speakers): the reader no longer takes
"1st Speaker - Sarah Chen" (a counted role, a spaced hyphen, a name) for a role line with no
name, so such lines read as their colon form does; and it counts the lines it took nothing from
and does not know for a header, a time or a speech's details (a second name under a role line,
a line of notes). When that count is above zero the line under the box ends "N line(s) not
used." and the dialog offers "Add each line as a speaker" under it, as it does for a text it
cannot read. A role line still takes one name. No step's paste has such a line (IM-02, IM-07,
IM-14 and IM-15 read with none unused), so no Do or Expect moves. Logic only, no Zoom-only
surface: not run in the real client. Stand-ins: `agendaReader.test.js` ("a counted role and a
name set apart by a spaced hyphen", "lines it takes nothing from") and `AgendaImport.test.jsx`
("says how many lines it did not use…"); the Playwright pastes in
`e2e/zoom.agenda-import.spec.js` and `e2e/web.agenda-import.spec.js` assert unchanged lines.

Reviewed 2026-12-07 (fix/agenda-import-choices, the two ways told apart): for a text the reader
cannot read, the layout is unchanged (the main button, and a link under it) and the amber note
now names the recommended way and what the other adds, a short line each: "Recommended: AI finds
speakers and roles." (free plan: "With Pro, AI finds speakers and roles. See Pro"), then "Or add
each line as a speaker, headings too." With AI import off it holds only "Add each line as a
speaker, headings too." Under "N lines not used." the link reads "Or add each line as a
speaker." IM-08, IM-09 and IM-12 follow. Wording of a panel only, no Zoom-only surface: not run
in the real client, `verified_at` unchanged. Stand-ins: `e2e/zoom.agenda-import.spec.js` ("Pro: a
text no format matched recommends the AI read in a line, and the other way in a line under it"
for IM-09's note; "a format it does not know adds nothing…" for IM-08; "free plan, AI import
released…" for IM-12), in Chromium and WebKit, and `AgendaImport.test.jsx`.

### IM-16 · auto · The import offers to create the roles a paste names that the device lacks, each unticked (#241)
Do: first run IM-04 (clean device). Agenda tab → Import Text. Put these five lines on the
clipboard (`printf 'Sarah Chen (Standard Speech)\nPriya Sharma (Grammarian, 2-3 min)\nJordan Blake (Ah Counter, 1-2 min)\nLi Wei (Word of the Day)\nAna Costa (Ah Counter)\n' | pbcopy`),
click the text box and paste with ⌘V. Do not press Import. Press "Create these roles (3)".
```
Sarah Chen (Standard Speech)
Priya Sharma (Grammarian, 2-3 min)
Jordan Blake (Ah Counter, 1-2 min)
Li Wei (Word of the Day)
Ana Costa (Ah Counter)
```
Expect: under "Found 5 speakers. 4 need a role: you pick it after import." a blue box reads
"3 roles aren't in your list: Grammarian, Ah Counter, Word of the Day." with the button
"Create these roles (3)": three names for four rows, Ah Counter once. The dialog's title becomes
"Create roles" and lists three rows, none ticked, "0 of 3 ticked" above them: Grammarian (1 row)
2:00 / 2:30 / 3:00 "From the agenda: 2–3 min"; Ah Counter (2 rows) 1:00 / 1:30 / 2:00 "From the
agenda: 1–2 min"; Word of the Day (1 row) 0:30 / 0:45 / 1:00 on an amber row, "Check the times:
the agenda gives no length". "Create roles" is greyed out. Every field fits the panel, no
sideways scroll.
Evidence: screenshots of the box and of the panel. Request log: no `POST /api/agenda/import`
(the names come from the paste; no AI, no Pro).

### IM-17 · auto · Back changes nothing; Create adds the ticked roles, and the paste is read again with them (#241)
Do: from IM-16's panel, tick Grammarian, set its Yellow to 1:00, then set it back to 2:30. Press
Back. Press "Create these roles (3)" again; tick Grammarian and Ah Counter and press "Create 2
roles". Then press Import, and open Live tab → Edit timing rules.
Expect: with Yellow at 1:00 the row turns red with "Yellow must be after green." and the button
is greyed out; at 2:30 it reads "Create 1 role". Back returns to "Import Speakers" with the text
and the line under the box as before, and nothing in Edit timing rules. After Create: the toast
"Created 2 roles: Grammarian, Ah Counter", the import dialog again, the line under the box
"Found 5 speakers. 1 needs a role: you pick it after import.", and the blue box now "1 role
isn't in your list: Word of the Day." with "Create this role". Nothing is on the agenda until
Import. After Import: five rows, only Li Wei highlighted; Edit timing rules lists Grammarian 2:00
/ 2:30 / 3:00 and Ah Counter 1:00 / 1:30 / 2:00 at the end.
Evidence: screenshots of the error, the toast and the rows. Page script: `toastmaster_role_rules`
gains `Grammarian` (green 120) and `Ah Counter` (green 60) only after Create; `toastmaster_agenda`
is absent until Import, then Priya Sharma, Jordan Blake and Ana Costa carry their roles and
`rules`. PostHog `role_added` twice (`surface: "agenda"`) and `agenda_roles_created` with
`offered: 3`, `ticked: 2`, `created: 2`, `names_edited: 0`, `times_edited: 0`, `step: "paste"`.

### IM-18 · auto · On a device running its club's role list, Create asks to make a copy first (#241)
Do: skip (⏭) on a device in no club. Otherwise, with "Club" chosen in Edit timing rules: run
IM-16's paste, press "Create these roles", tick Grammarian, press "Create 1 role", and press
Cancel on the question. Press "Create 1 role" again and press "Make my copy".
Expect: the question "Make your own copy?" ("Creating these roles makes your own copy of the
club's presets and switches this device to it. …") over the dialog. Cancel leaves the panel as it
was, Grammarian still ticked, and nothing created. "Make my copy" creates it: Edit timing rules
now shows "Mine", with the club's roles and Grammarian.
Evidence: screenshot of the question. PostHog `club_presets_forked` (`surface: "zoom"`) once,
then `agenda_roles_created`. Afterwards choose "Club" again in Edit timing rules to put the device
back (it drops the copy).

### IM-19 · auto · The "rows need a role" banner creates a role for rows already imported, and it times on real video (#241)
Do: Clear All, and remove Grammarian and Ah Counter in Edit timing rules if IM-17 left them. Paste
IM-16's five lines and press Import (no create). On the Agenda tab press "Create these roles (3)"
in the red banner; tick Ah Counter, rename it `Ah-Counter Report`, set Green 0:05 / Yellow 0:10 /
Red 0:15 and press "Create 1 role". Click Jordan Blake, press START and let it run 16 seconds;
press STOP.
Expect: the banner reads "4 rows need a role. …" with the red "Create these roles (3)" under it.
The panel opens as "Create roles". After Create: the toast "Created Ah-Counter Report", Jordan
Blake and Ana Costa no longer highlighted, the banner "2 rows need a role." with "Create these
roles (2)". On the timer the card turns green at 0:05, yellow at 0:10 and red at 0:15 on the
real video.
Evidence: screenshots of the banner, the rows after Create and the video at each colour. Page
script: both rows' `role` is `Ah-Counter Report` with `rules.green` 5. PostHog
`agenda_roles_created` with `step: "agenda"`, `names_edited: 1`, `times_edited: 1`. Then Clear All
and remove the roles this step and IM-17 added.

Added 2026-12-15 for #241's Create these roles (AC-21 to AC-26, `feat/241-create-roles`): the
blue box under a paste the reader read, and under an AI read's list (design B's sheet is
new-look NL-32), opens a panel of the roles the rows name that the device lacks. The reader now
keeps a slot's length for a row with no role ("(Grammarian, 2-3 min)", "(2-3 min)", a Time column
under a head, an EasySpeak "(4:00-6:00 min)" line), and "Name (Role, 2-3 min)" now matches the role
by its name, where the length used to keep it from matching. The AI read is asked for the length
too (`len`, read by `parseSlotLength` on the Worker). Not run in the real client: the panel adds
no Zoom Apps SDK call, no file dialog, no clipboard, no `confirm` (the club question is the app's
own dialog) and no new request; the Worker's prompt change reaches no Zoom-only surface. Stand-ins,
in Chromium and WebKit: `e2e/zoom.create-roles.spec.js` ("free plan: the import offers…" for
IM-16, "Create stays off…" and "created roles are matched…" for IM-17, "the "rows need a role"
banner…" for IM-19's create half, "the Create roles panel fits a 360px / 400px panel"), and
`AgendaTab.test.jsx` "asks first on a device running its club's list…" for IM-18. IM-19's video
colours are what only the client shows; the release check gives these steps their real run.
`verified_at` unchanged.
Reviewed 2026-12-22 against two fixes to Create on the same branch: a person whose name stands
below a length or a blank line under the role is still read after Create (roles the reader knows
read the same whether or not the device has them), and a built-in role the device had removed comes
back for good, in its own place in Edit timing rules rather than at the end. No step moves: IM-17
creates roles that are not built-ins, from rows with the role in brackets. Stand-ins:
`agendaRoles.test.js` "creating the roles an agenda names never loses anyone it named" and
`TimerContext.test.jsx` "addRoleRules: a built-in role the user had removed". Not run in the real
client: no Zoom-only surface.
Part run 2026-12-23, the release check for #303: dev 66a954e with FLAGS_FORCE "0", Zoom for Windows, a
device in no club. IM-16 and IM-17 passed as written, except that the five lines were typed, not
pasted. IM-19 passed on the one row IM-17 leaves without a role (Li Wei, Word of the Day) instead of
starting over: renamed `Word-of-Day Report` with 0:05 / 0:10 / 0:15 from the red banner, and the real
video turned green, yellow and red on time. IM-18 was skipped: no club. The other steps were not run,
so `verified_at`, `verified_on` and `status` stay as they are.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech applies to it
  and no longer stops the clock, in `TimerContext.jsx`. A Custom row's own times stay with the row when they are changed during its speech.
  The saved session has a valid time typed right before the app closed. What an import reads and how many rows it adds are the same;
  no step moves. timer-core TC-33 covers it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): an imported row whose role is Custom follows a later edit of
  the saved Custom times until someone sets others on it, and the Agenda tab's form starts on the saved Custom times. What an
  import reads and how many rows it adds are the same; no step moves. `TimerContext.test.jsx` ("a Custom speaker from a paste …
  (#379)") and `AgendaTab.test.jsx` stand in. An edit there that changes only the name leaves the times of a speech under way alone. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `AgendaTab.jsx` and
  `useAgendaEditor.js` read min:sec or seconds for the add form's Custom times from the shared setting
  instead of a copy of their own. Import and Create roles are unchanged; no step moves.
  `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)") stand in. Not rerun.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): the Agenda tab's buttons, Paste agenda among them, and the add form's fields get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` stands in. Not rerun.
- Reviewed against the timer going on while Zoom covers the app (`fix/colours-while-app-covered`, 2026-12-24): in `TimerContext.jsx` only the
  running timer's effect changes. The agenda import functions are untouched; no step moves.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): `TimerContext.jsx`'s FINISH now asks the overlay layer to time the video going idle. The agenda import functions are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): `TimerContext.jsx` gains
  `readTimerNow`, which only reads the running timer. The agenda import functions are untouched; no step moves.
- Reviewed against #241, Bulk edit roles (`feat/241-roles-bulk-edit`, 2026-12-12): the generic
  parts of `worker/agenda-import.js` (reading the JSON or form input, telling a file's type, the
  document converter and its Markdown clean-up, the Workers AI and OpenRouter calls, the minute
  limiter, the day counter and the analytics event) moved to `worker/ai-read.js`, which the new
  role reader (`worker/roles-import.js`) shares; `worker/ai-read.js` is added to `covers`.
  `agenda-import.js` keeps every export, prompt, answer, log tag and KV key, and takes its 24 h
  time limit from `packages/shared/roleListText.js` (the same 86,400 s). No behaviour changes:
  `worker/agenda-import.test.js` passes unchanged and stands in. One thing an agenda read now
  shares: a role read in Bulk edit roles counts on the same limiter key `agenda-ai:<uid>` and day
  counter `agenda-ai:<uid>:<date>` (#241 AC-18), so the 6 a minute and about 50 a day are for
  both readers together; `worker/roles-import.test.js` proves the shared count. No step's Do or
  Expect moves; not rerun. Bulk edit roles itself is [roles-bulk-edit](roles-bulk-edit.md).
- Reviewed against the new look's questions (`feat/new-look-feedback`, 2026-12-08):
  `TimerContext.jsx`'s FINISH also counts the speech towards the new look's question when design B
  is on screen (a local counter in `toastmaster_prompts`). What FINISH sends to Zoom, and when, is
  unchanged; no step moves.
- Custom roles that come from Club Pro presets, or from older saved rules with no role
  order. The PR now covers these too (`customRoleNames` comes from the dropdown, not from
  `customRoleOrder`). Unit test: `TimerContext.test.jsx` "imports a custom role whose rules
  were saved without a role order". A real-client step belongs in `pro-club` once that spec
  is migrated.
- What counts as the same name (case, spacing, punctuation, word order), a hidden built-in or
  deleted custom role in brackets, rows saved before #91 as `Table Topics`, and the Edit
  modal's "Pick a role…" start. Unit tests in `simpleFormatParser.test.js`,
  `TimerContext.test.jsx` and `AgendaTab.test.jsx` cover these; the client adds nothing.
- The reader's rules themselves. Which lines of a text are rows in each layout (two cells by
  tab or wide spaces, role first or name first; role on one line and name on the next; brackets;
  a dash, a colon, a bar or another mark; a bare space when most lines have it), which lines
  only describe the row above, a role with nobody in it, a name that holds a role word ("Tim
  Timer"), and every case of a role's name (case, spaces, marks, words run together, numbers kept
  apart: "1-2min" is not "12min"; a misspelling is another name). Unit tests in
  `agendaReader.test.js` and `roleNames.test.js`; `e2e/zoom.agenda-import.spec.js` and
  `e2e/web.agenda-import.spec.js` run them in a plain browser. IM-02, IM-07, IM-14 and IM-15
  prove the paste and the device's real role list in the client.
- What the reader still reads wrongly, by design or not yet: a role with nobody in it takes the
  line below it as its name when it cannot know that line for a role (a role it has no word for
  on a device with no role of that name, "Jokemaster", or a role worded with more than its name,
  "Grammarian:" or "Toastmaster of the Evening"); a line whose two parts are both roles, or
  neither, stays whole as a name ("Carol - Keynote Address"); a longer wording of an untimed role
  ("Toastmaster of the Evening", "Timer report") is not left out but asks for a role. No step
  covers these.
- What the reader claims nothing of, so that the AI read or "Add each line" takes over: a
  schedule with clock times, a table with more columns than role and name (unless a line names
  the columns, "Role  CL  Presenter"), a table it cannot tell the role column of, prose, and a
  list of names with a few role words in it. `agendaReader.test.js` covers the rules; IM-08 and
  IM-09 prove one such text in the client. The client adds nothing to the rest.
- A file is read more strictly than a paste (#111), because nobody sees its text: the
  reader's rows count only when at least half of them got one of the user's roles and no line
  has a clock time; everything else goes to the model, which can say which role a "1st
  Speaker" is. When the reader did read a file, its list offers "Read it with AI" and sends the
  same file again. Unit tests and `e2e/zoom.agenda-import.spec.js`; the
  fixture files here are in no known format, so IM-10 and IM-11 always reach the model.
- What the Worker does with a read (#111): the session, flag and Pro checks, the 6-a-minute
  limit and the daily count of about 50 (kept in KV, so approximate: a burst can pass more),
  the file types, the document converter, the reader's pass over a file's text, Workers AI and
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
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- RESET letting go of the agenda row and taking the role's current rules (`TimerContext.jsx`
  `releaseSpeaker`, 2026-11-25). Reviewed: it clears `activeSpeakerId` and the current speaker,
  not the rows the import made; no step here presses RESET. See [timer-core](timer-core.md)
  TC-15. Not rerun for it.
