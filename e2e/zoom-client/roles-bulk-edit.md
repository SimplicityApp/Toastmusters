---
id: roles-bulk-edit
title: Bulk edit roles in the Zoom client, the simple format read on the device and, for Pro, an AI read and an upload
status: current
covers:
  - packages/shared/roleListText.js
  - packages/shared/rolesImport.js
  - packages/ui/RolesBulkEdit.jsx
  - apps/zoom-app/src/components/EditRulesModal.jsx
  - apps/zoom-app/src/hooks/useRolesBulkEditDialog.js
  - apps/zoom-app/src/hooks/useRolesAi.js
  - apps/zoom-app/src/hooks/useRulesEditor.js
  - worker/roles-import.js
  - worker/ai-read.js
automated:
  - packages/shared/__tests__/roleListText.test.js
  - packages/shared/__tests__/rolesImport.test.js
  - packages/ui/RolesBulkEdit.test.jsx
  - apps/zoom-app/src/components/EditRulesModal.test.jsx
  - apps/zoom-app/src/b/RulesSheet.test.jsx
  - worker/roles-import.test.js
  - e2e/zoom.roles-bulk-edit.spec.js
  - e2e/web.roles-bulk-edit.spec.js
  - e2e/zoom.time-fields.spec.js
needs:
  - dev deployed from this branch, with origin/dev merged first
  - FLAGS_FORCE as committed for dev, "1,new_look=0,polls_zoom=0" (`pro` and `roles_ai` on, today's panel); RB-12 needs `new_look` on, "1,polls_zoom=0", and the device on design B (press "Try the new look", or set `localStorage.toastmaster_new_look_choice` to "new" and Refresh app); put the committed value back after
  - ENTITLEMENT_ENFORCE as committed for dev ("0")
  - RB-06 to RB-09 need a device on Pro (club Pro counts; the test device is in Claude Test Club) and the dev Worker's `AI` binding and `OPENROUTER_API_KEY` (both on dev since #111); RB-10 needs a free Zoom account in no Pro club
  - club presets not live on this device (not in a club, or "Mine" in Edit Timing Rules); on the club's list, Save asks "Make your own copy?", which no step here runs (see Not covered)
  - no role on the device named Ah Counter, Joke Master, Grammarian or Toastmaster of the Evening; RB-03 adds Ah Counter and Joke Master and RB-11 removes them again, and RB-06, RB-08 and RB-09 read Grammarian and Toastmaster of the Evening but save nothing; note any the device has, with its times, in the run log; with Ah Counter or Joke Master there, skip (⏭) RB-03, RB-04 and RB-11, which would change it; with Grammarian or Toastmaster of the Evening there, RB-06 to RB-09 list it as changed or count it unchanged instead of adding it
  - before RB-01, a screenshot of the device's rows in Edit Timing Rules, top to bottom with their times; RB-11 must leave exactly this list
  - before RB-06, the account's day counter `agenda-ai:<uid>:<UTC date>` in KV (`kv key list --prefix agenda-ai:`; absent means 0)
  - the files in `e2e/zoom-client/fixtures/roles-import/`, names in them invented; `roles.txt` (the simple format, a `#` line first), `meeting-guide.txt` (prose; seven roles with a time range, two with none), `roles-guide.docx` (`meeting-guide.txt` through `textutil -convert docx`), `timing-card.png` (a screenshot of `timing-card.html`, wider than tall)
  - text goes on the clipboard with a UTF-8 locale (`LC_ALL=en_US.UTF-8 pbcopy`), as the lines below and `roles.txt` hold en dashes; save the user's clipboard first and put it back at the end
verified_at: 0756da6
verified_on: 2026-12-14
---

# Bulk edit roles in the Zoom client: the simple format read on the device, and for Pro an AI read and an upload

Added for #241. Edit Timing Rules → Bulk edit roles opens a text box that holds the device's
roles, one per line in the simple format: `Name: green / yellow / red`, with `+ m:ss` at the end
for a grace after red that is not the role's default. A text in that format is read on the
device, free and with no request. Any other text (a meeting guide, an agenda, a timing card),
and an uploaded file or picture, is read by an AI model for Pro, behind `roles_ai`. Either way
the dialog lists what would change (added, changed, removed), puts the ticked rows into the
editor's rows on Apply, and nothing is stored until the editor's own Save. The reader, the
diff, the dialog and the Worker are unit-tested, and the dialog runs in Playwright with the
Zoom SDK mocked and the Worker stubbed. This spec proves the deployed Zoom build: a paste into
the real webview, the device's real role list, Save through the real storage, the macOS file
dialog over Zoom (AC-12), a text and a file reaching the Worker from the `zoom.` host with the
Zoom session, the real models' answers, and design B's sheet at the panel's width.

## Purpose
Catches a bulk edit that changes roles nobody ticked (a partial list pasted over the box
removing every other role), a box that does not open on the list the editor shows, an edit
stored before Save or lost by it, a text in the format that leaves the device, an upload
control that opens no file dialog inside Zoom's embedded browser, a file that never reaches
the Worker from the `zoom.` host, a model that gives a time to a role the text gives none, and
a Worker that keeps or logs what it read.

## Steps

### RB-01 · auto · Bulk edit roles sits beside Add role and opens on the editor's roles, in the format (AC-1, AC-2)
Do: Live tab → "Edit timing rules". Take the screenshot of the rows from `needs`. Scroll to the
end of the rows and press "Bulk edit roles", right of "Add role".
Expect: at the panel's width each row has Green and Yellow on one line and Red and Grace on the
next, with every time field whole. Then a "Bulk edit roles" dialog over Edit Timing Rules, with an X ("Close bulk edit"), that
fits the panel with no sideways scroll. Its first line reads "One role per line: name, then
green / yellow / red. Add + and a time for grace after red. Edit, paste over it, or upload a
file. Nothing changes until you review and save." The box holds one line per row of the editor,
in the same order, each `Name: green / yellow / red` with that row's times as m:ss, and
` + m:ss` at the end only where the row's Grace is not the role's default: a built-in's own as
shipped (0:15 for Short Roles, Table Topics Evaluation and Custom, 0:30 for the other
built-ins), and 0:30 for a role the user added. No line for Take a Break. Under the
box: "N roles in the format." (N the number of rows) and "Not what you expected? Read it with
AI"; then "Review changes" and Cancel; under them "Upload a photo or file" with a PRO tag, and
the line "A PDF, Word or Excel file, a text file, or a photo of your timing card or meeting
guide, up to 5 MB. AI lists the roles for you to check."
On a device with the shipped list (nothing edited, nothing hidden) the box is exactly these
eight lines, none with a grace, since each built-in keeps its own:
```
Short Roles: 0:30 / 0:45 / 1:00
Table Topics Speech: 1:00 / 1:30 / 2:00
Table Topics Evaluation: 0:30 / 0:45 / 1:00
Standard Speech: 5:00 / 6:00 / 7:00
Ice Breaker: 4:00 / 5:00 / 6:00
Speech Evaluation: 2:00 / 2:30 / 3:00
General Evaluation: 3:00 / 4:00 / 5:00
Custom: 0:30 / 0:45 / 1:00
```
Evidence: screenshots of the rows and of the box, compared line by line in the run log.
PostHog `roles_bulk_edit_opened` with `surface: "zoom"`, `look: "today"`, `roles: N`. With the
webview inspector on, a page script reads the box
(`document.querySelector('textarea[aria-label="Roles as text"]').value`).

### RB-02 · auto · The text as it opened changes nothing (AC-3)
Do: in the dialog from RB-01, press "Review changes", then "Done". Then Cancel in Edit Timing
Rules.
Expect: the review reads "No changes", lists no role, and offers Back and "Done". Done closes the
dialog and leaves Edit Timing Rules with the same rows; Cancel closes it.
Evidence: request log: no `POST /api/roles/import`. PostHog `roles_bulk_edit_read` (`via:
"format"`, `input: "text"`, `provider: null`, `outcome: "ok"`, `rows: N`), and no
`roles_bulk_edit_applied`, `role_added` or `rules_edited`. Page script:
`toastmaster_role_rules` and `toastmaster_role_order` the same before and after.

### RB-03 · auto · Two roles added in the format: read on the device, applied as unsaved rows, stored by Save (AC-4, AC-14)
Do: Edit timing rules → Bulk edit roles. Click in the box, press ⌘↓ (the end of the text, on
the empty line after the last role) and paste these two lines (`pbcopy`, ⌘V):
```
Ah Counter: 1–2 min
Joke Master: 0:30 / 0:45 / 1:00 + 0:20
```
Press "Review changes", then "Apply 2 changes". Look at the rows of Edit Timing Rules, then
press "Save Changes".
Expect: after the paste, "N+2 roles in the format." The review reads "2 added · N unchanged",
with one list, Added: "Ah Counter" with "1:00 / 1:30 / 2:00 · grace 0:30" (the range: green at
its low end, red at its high end, yellow halfway) and "Joke Master" with "0:30 / 0:45 / 1:00 ·
grace 0:20", both ticked. Apply closes the dialog. Edit Timing Rules now ends with two new rows,
their name boxes reading "Ah Counter" and "Joke Master", with those Green, Yellow, Red and Grace
times. Nothing is stored before Save. Save Changes closes the editor, and the Live tab's role
dropdown lists Ah Counter and Joke Master after the device's other roles.
On the shipped list: "10 roles in the format." and "2 added · 8 unchanged".
Evidence: request log: no `POST /api/roles/import` during the step (the format is read on the
device). PostHog `roles_bulk_edit_read` (`via: "format"`, `input: "text"`, `outcome: "ok"`,
`rows: N+2`), `roles_bulk_edit_applied` (`added: 2`, `changed: 0`, `removed: 0`, `unticked:
0`), then two `role_added`; neither bulk event carries a role name. Page script: before Save,
`toastmaster_role_rules` has no "Ah Counter"; after it, `"Ah Counter": {green: 60, yellow: 90,
red: 120, graceAfterRed: 30}` and `"Joke Master": {green: 30, yellow: 45, red: 60,
graceAfterRed: 20}`, and `toastmaster_role_order` ends with both.

### RB-04 · auto · A partial list changes one role and removes none until a removal is ticked (AC-4, AC-7)
Do: Edit timing rules → Bulk edit roles. Select everything in the box (⌘A) and paste the one
line `ah-counter: 1:30 / 2:00 / 2:30`. Press "Review changes". Tick one row of the Removed list,
read the main button, and untick it again. Press "Apply 1 change", then "Save Changes".
Expect: after the paste, "1 role in the format." The review reads "1 changed · M removed", M
being every other role in the editor, Joke Master among them. Changed: "Ah Counter" (the
editor's spelling: `ah-counter` names the same role) with "1:00 / 1:30 / 2:00 → 1:30 / 2:00 /
2:30", ticked. Removed: one row per other role, with its times and "Removes the role", each
unticked. The main button reads "Apply 1 change", "Apply 2 changes" while one removal is ticked.
After Apply, Edit Timing Rules still lists every role, Ah Counter with Green 1:30, Yellow 2:00
and Red 2:30. After Save only Ah Counter's times have changed.
On the shipped list with RB-03's roles: M is 9.
Evidence: PostHog `roles_bulk_edit_applied` (`added: 0`, `changed: 1`, `removed: 0`, `unticked:
M`) and `rules_edited` for Ah Counter. Page script: `toastmaster_role_rules["Ah Counter"]` is
`{green: 90, yellow: 120, red: 150, graceAfterRed: 30}`, and the rules and the order hold as
many roles as after RB-03. Request log: no `POST /api/roles/import`.

### RB-05 · auto · Lines with bad times, a repeat or another shape hold the review back and say why (AC-5, AC-6)
Do: Edit timing rules → Bulk edit roles. ⌘↓ in the box and paste:
```
Grammarian: 2:00 / 1:30 / 3:00
Ah Counter: 1:00 / 1:30 / 2:00
```
Look at the dialog. Then press ⌘↓, and Return if the caret is not on an empty line (a paste
that ends without a newline leaves it at the end of the Ah Counter line, and the next paste
would join that line), and paste one more line: `Table Topics Master 15 min`. Do not press the
main button. Cancel the dialog, then Cancel Edit Timing Rules.
Expect: after the first paste, "Fix the highlighted lines to go on.", "Review changes" greyed
out, and a red list under the box (named "Lines to fix") with two entries: "Line L: Grammarian:
2:00 / 1:30 / 3:00" with "Yellow must be after green.", and "Line L+1: Ah Counter: 1:00 / 1:30 /
2:00" with "Ah Counter is already on line K." (K the pre-filled Ah Counter line). After the
second paste, "Some lines are not in the format.", a third entry "Line L+2: Table Topics Master
15 min" with "Not in the format. Write it like: Ah Counter: 1:00 / 1:30 / 2:00", and the main
button reads "Read with AI": with Pro, the whole text can go to the AI instead of being fixed
(AC-6). Cancel closes the dialog with nothing applied.
On the shipped list with RB-03's roles: L is 11 and K is 9.
Evidence: screenshots after each paste. Request log: no `POST /api/roles/import`. PostHog: no
`roles_bulk_edit_read` or `roles_bulk_edit_applied` from the step. `toastmaster_role_rules`
unchanged.

### RB-06 · auto · Pro: a meeting guide is read by AI; it only adds and changes, flags a role with no time, and Cancel keeps nothing (AC-8, AC-9, AC-14, AC-19)
Do: Edit timing rules → Bulk edit roles. ⌘A in the box and paste
`fixtures/roles-import/meeting-guide.txt`. Press "Read with AI". When the review appears,
press "Apply N changes" (N as shown). Then press Cancel in Edit Timing Rules and open Edit
timing rules again.
Expect: after the paste, "We don't recognise this format.", an amber note "We don't recognise
this format. Write one role per line, like:" over `Ah Counter: 1:00 / 1:30 / 2:00` and
"Recommended: AI reads it for you.", and the main button "Read with AI". After the press:
"Reading your text…" with the box greyed, for a few seconds (agenda reads took 3 to 18 s,
usually about 5; past 20 s the Worker stops waiting for Workers AI and asks OpenRouter, which
can take about 25 s in all). Then the review, with no Removed list (the AI never removes):
- Changed: Ah Counter "1:30 / 2:00 / 2:30 → 1:00 / 1:30 / 2:00", RB-04's times back to the
  guide's 1 to 2 minutes.
- Added: Grammarian "2:00 / 2:30 / 3:00 · grace 0:30".
- Added: Toastmaster of the Evening "0:30 / 0:45 / 1:00 · grace 0:15" (the Custom defaults),
  highlighted amber with "Check the times": the guide gives it no time.
- No row for Joke Master: the device has it and the guide gives it no time, so it is left as
  it is and counted as unchanged.

The speeches and evaluations (5 to 7, 4 to 6, 2 to 3 and 3 to 5 minutes, and Table Topics 1 to
2) land on the device's role of that kind when it has one, counted as unchanged where the times
match, or are added in the guide's words. A model's answer varies, so note what it listed. A
Toastmaster of the Evening with times, or left out, is the model guessing or dropping a role:
log it as ⚠️ with what it gave. After Apply, Edit Timing Rules shows Ah Counter at 1:00 / 1:30 /
2:00 and the added roles as new rows at the end, unsaved. After Cancel and reopening: Ah
Counter at 1:30 / 2:00 / 2:30 again, and no Grammarian or Toastmaster of the Evening row.
On the shipped list with RB-03 and RB-04's roles, when the model names the speeches and
evaluations as the device does: "2 added · 1 changed · 9 unchanged".
Evidence: screenshots of the note and of the review. Request log: one `POST /api/roles/import`
→ 200 from the `zoom.` host, and no line of the run's Worker log holds the guide's words (grep
it for `Riverside` and `filler`). PostHog from this device: `roles_bulk_edit_read` (`via:
"ai"`, `input: "text"`, `provider` `workers-ai`, or `openrouter` when Workers AI was out,
`outcome: "ok"`, `rows`), `roles_bulk_edit_applied`, and no `role_added` or `rules_edited`.
The Worker's `roles_ai_read` (`kind: "paste"`, `outcome: "ok"`, `via: "ai"`, `provider`,
`model`, `roles_count`, `ms`), holding no role name and no text. KV: the day counter from
`needs` is one higher (allow about 60 s for the read cache): the count agenda reads use too
(AC-18). Page script: `toastmaster_role_rules` the same before the read and after the reopen.
With the inspector on, the request's JSON holds `text` and `roles`, the editor's role names
without Custom and Take a Break.

### RB-07 · auto · Pro: the upload opens the macOS file dialog, and a text file in the format comes back to the box with no model (AC-10, AC-12)
Do: Edit timing rules → Bulk edit roles → "Upload a photo or file". In the macOS file dialog
press ⌘⇧G, type the path of `fixtures/roles-import/roles.txt`, Return, then Open (the Open
button has at times needed a second click in this client). When the review appears, press
Back. Then Cancel the dialog and Cancel Edit Timing Rules.
Expect: the system file dialog opens over the Zoom window. After Open: "Reading roles.txt…",
then the review at once, with no "Read with AI" step and no picture line. It lists Grammarian
under Added ("1:30 / 2:00 / 2:30 · grace 0:15"), Ah Counter under Changed ("1:30 / 2:00 /
2:30 → 1:00 / 1:30 / 2:00", the file's `1–2 min`), and each role of the device that the file
does not name under Removed, unticked, Joke Master among them. The file's other lines are
added, changed or counted as unchanged against the device's roles of those names. Back shows
the box holding the file's ten lines, the `#` line first, and "9 roles in the format." Cancel
changes nothing.
On the shipped list with RB-03 and RB-04's roles: "1 added · 2 changed · 2 removed · 6
unchanged" (Speech Evaluation "2:00 / 2:30 / 3:00 → 2:00 / 2:45 / 3:30" is the other change;
Custom and Joke Master are the removals).
Evidence: screenshot of the file dialog over Zoom, and of the review. Request log: one `POST
/api/roles/import` → 200 from the `zoom.` host. PostHog: the Worker's `roles_ai_read` (`kind:
"text"`, `outcome: "ok"`, `via: "format"`, no `provider` or `model`), and the device's
`roles_bulk_edit_read` (`via: "format"`, `input: "file"`, `provider: null`, `outcome: "ok"`,
`rows: 9`). KV: the day counter no higher than after RB-06 (no model read, AC-10). Page
script: `toastmaster_role_rules` unchanged.

### RB-08 · auto · Pro: a Word file in no known format is converted and read by the model (AC-10)
Do: Edit timing rules → Bulk edit roles → "Upload a photo or file", and pick
`fixtures/roles-import/roles-guide.docx` in the file dialog as in RB-07. When the review
appears, press Back. Then Cancel the dialog and Cancel Edit Timing Rules.
Expect: "Reading roles-guide.docx…", then a review like RB-06's, from the same guide: Ah
Counter changed to 1:00 / 1:30 / 2:00, Grammarian added, Toastmaster of the Evening added with
"Check the times", no Removed list and no picture line. Back returns to the box as it opened,
the device's roles: a model's read never replaces the text. Nothing is stored.
Evidence: request log: one `POST /api/roles/import` → 200 from the `zoom.` host. PostHog:
`roles_ai_read` (`kind: "document"`, `outcome: "ok"`, `via: "ai"`, `provider`, `model`), and
`roles_bulk_edit_read` (`via: "ai"`, `input: "document"`, `outcome: "ok"`). KV: the day counter
one higher than after RB-07.

### RB-09 · auto · Pro: a picture of a timing card is read, with the line to check each one (AC-10)
Do: Edit timing rules → Bulk edit roles → "Upload a photo or file", and pick
`fixtures/roles-import/timing-card.png` in the file dialog as in RB-07. When the review
appears, press Back. Then Cancel the dialog and Cancel Edit Timing Rules.
Expect: "Reading timing-card.png…", then the review with an amber line at its top: "Read from
a picture: check each one." It lists Ah Counter under Changed ("1:30 / 2:00 / 2:30 → 1:00 /
1:30 / 2:00") and Grammarian under Added ("2:00 / 2:30 / 3:00 · grace 0:30"), and no Removed
list. The card's other five rows (Table Topics, Ice Breaker, Prepared speech, Speech
evaluation, General Evaluator) land on the device's roles of those kinds, counted as unchanged
where the times match, or are added in the card's words, each with the card's three times;
note which. No row says "Check the times": every role on the card has its three times. Back
returns to the box as it opened.
Evidence: screenshot of the review. Request log: one `POST /api/roles/import` → 200 from the
`zoom.` host. PostHog: `roles_ai_read` (`kind: "image"`, `outcome: "ok"`, `via: "ai"`,
`pictures: 1`: the card is wider than tall, so it goes as one picture, not in bands), and
`roles_bulk_edit_read` (`via: "ai"`, `input: "image"`).

### RB-10 · human · A free plan has Bulk edit roles and the format, and sees the AI read and the upload locked (AC-16)
Do: on a Zoom account with no Pro and in no Pro club, with `pro` and `roles_ai` on: Live tab →
Edit timing rules → Bulk edit roles. Press "Review changes", then Back. ⌘A in the box and paste
`fixtures/roles-import/meeting-guide.txt`. Press "See Pro" and close the Upgrade dialog; press
"Upload a photo or file" and close the Upgrade dialog. Then Cancel the dialog and Cancel Edit
Timing Rules.
Expect: the box opens on the account's roles as in RB-01, and "Review changes" gives "No
changes": the format is free. There is no "Read it with AI" under it. The upload button shows a
lock and a PRO tag. After the paste: "We don't recognise this format.", "Review changes" greyed
out and no "Read with AI", and the amber note with the example line and "With Pro, AI reads a
meeting guide, agenda or timing card. See Pro". "See Pro" and the upload button each open the
Upgrade dialog in place of the bulk edit; closing it brings the dialog back with the guide
still in the box. No file dialog opens.
Evidence: screenshots. Request log: no `POST /api/roles/import`. PostHog
`roles_ai_upgrade_opened` (`surface: "zoom"`) twice.
Human because it needs a second, free Zoom account signed in (the test device is on club Pro).

### RB-11 · auto · Cleanup: ticked removals take RB-03's roles out, and only on Save (AC-7, AC-14)
Do: Live tab → Edit timing rules → Bulk edit roles. Click in the box, press ⌘↓, then Shift+↑
twice to select the Ah Counter and Joke Master lines (the last two: RB-03 added them last; if
they are not, select those two lines where they are), and press Delete. Press "Review
changes". Tick "Remove Ah Counter" and "Remove Joke Master" and press "Apply 2 changes". Look at
the rows, then press "Save Changes".
Expect: after the delete, "N roles in the format.", N the count from the screenshot before
RB-01. The review reads "2 removed · N unchanged"; both rows show "Removes the role" and start
unticked, with "Apply 0 changes" greyed out; ticking both gives "Apply 2 changes". After Apply,
neither row is in Edit Timing Rules, though both are still stored. After Save the rows match the
screenshot from before RB-01.
Evidence: PostHog `roles_bulk_edit_applied` (`added: 0`, `changed: 0`, `removed: 2`,
`unticked: 0`). Page script: `toastmaster_role_rules` still holds "Ah Counter" after Apply, and
neither it nor `toastmaster_role_order` holds Ah Counter or Joke Master after Save. Request log:
no `POST /api/roles/import`. Screenshot of the rows beside the one from before RB-01.

### RB-12 · auto · Design B: Bulk edit roles opens as a sheet in place of the rules sheet, and Apply brings the rules back with the change (AC-1, AC-14)
Do: deploy FLAGS_FORCE "1,polls_zoom=0" and put the device on design B (see `needs`). ⋯ →
Roles & timing rules. Press "Bulk edit roles", beside "Add role". Press Escape. Press "Bulk
edit roles" again, press ⌘↓ in the box and paste `Ah Counter: 1–2 min`. Press "Review
changes", then "Apply 1 change". Close the rules sheet with its Close button, without Save, and
open ⋯ → Roles & timing rules again. Then put FLAGS_FORCE back to the committed value.
Expect: the button sits in one row with "Add role", in the same dashed style. It opens a sheet
titled "Bulk edit roles" in place of "Roles & timing rules" (one sheet at a time, no sideways
scroll at the panel's width), with Cancel left of "Review changes", "Upload a photo or file"
with its PRO tag under them, and the box holding the same lines as RB-01. Escape closes it and
brings the rules sheet back. After the paste, "N+1 roles in the format."; the review reads "1
added · N unchanged". Apply closes the bulk sheet, and the rules sheet comes back with a closed
row "Ah Counter 1:00 · 1:30 · 2:00" at the end. After closing without Save and reopening, there
is no Ah Counter row.
Evidence: screenshots of both sheets. PostHog `roles_bulk_edit_opened` (`surface: "zoom"`,
`look: "b"`, `roles: N`) twice, then `roles_bulk_edit_applied` (`added: 1`). Request log: no
`POST /api/roles/import`. Page script: no "Ah Counter" in `toastmaster_role_rules`.
[new-look](new-look.md) NL-31 runs the same sheet with `pro` off, as that spec deploys it: no AI
controls, and a row's unsaved edit kept across the swap.

## Not covered
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `EditRulesModal.jsx`
  and `useRulesEditor.js` read min:sec or seconds from the shared setting, so the switch in Edit Timing
  Rules also changes the Timer tab. The rows, the bulk edit and its text (always m:ss) are unchanged; no
  step moves. `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)")
  stand in. Not rerun.
- Reviewed against the overlapping time fields (`fix/347-timing-rules-fields-overlap`, 2026-12-31,
  #347): `EditRulesModal.jsx` puts a role's four times two to a line in a window under 640 px, where
  four in a row overlapped in min:sec. Layout only, not the Zoom-only surface: RB-01 now says how
  the rows look, and `e2e/zoom.time-fields.spec.js` "the time fields in Edit Timing Rules are apart
  on a …px Zoom panel (#347)" stands in, in Chromium and WebKit. No other step moves; not rerun.
- Reviewed against #241's Create these roles (`feat/241-create-roles`, 2026-12-15): `roleListText.js`
  exports the times check it already ran (`roleTimesProblem`, same messages) and gains
  `parseSlotLength`, which the agenda reader and the agenda AI read use for a slot's length. The
  simple format, its range rule, the pre-fill, the diff and every message are unchanged;
  `roleListText.test.js` passes unedited. No step moves; not rerun. Create these roles is
  [agenda-import](agenda-import.md) IM-16 to IM-19.
- The reader's rules: every time shape it takes (`1-2m`, `1 to 2 minutes`, `90s-2min`, `5 / 6 /
  7 min`, `,` and `|` between times, h:mm:ss), the range rule for every built-in, `#` comments,
  a colon inside a name, grace, each error and its message, a line for Take a Break, and the
  limits, which hold only for what the text adds: a new role's name over 60 characters and more
  than 60 roles are refused ("At most N roles.", N the larger of 60 and the user's own count),
  while a role the user has keeps its long name, a user with more than 60 roles can list them
  all, and a role named "# Speeches" reads back while a commented-out "# Ah Counter" line stays
  a comment. Unit tests in `roleListText.test.js`; RB-03 to RB-05 and RB-07 prove a few of them
  with text pasted into, or uploaded through, the real webview.
- The diff and how it lands in the editor: changed and removed in the editor's order, added in
  the text's, a built-in's own grace as its default (so the pre-fill reads back as "No
  changes"), an AI read keeping a role's own grace, an untimed AI row on a role the user has,
  a role removed and added back in one edit, and a new row with a typed name in the box.
  `roleListText.test.js`, `RolesBulkEdit.test.jsx` and `EditRulesModal.test.jsx`.
- A row made with Add role and given the name of a role a bulk edit took out: Save brings that
  role back with the row's times, with no "already exists", and a built-in stays a built-in
  (not hidden, no `role_added`). `EditRulesModal.test.jsx` "brings back a role it took out when
  Add role gives a new row its name, as the same role", in both apps.
- A bulk edit of the club's list (AC-14, AC-15): Save asks "Make your own copy?", Cancel there
  writes nothing, and a confirm edits the device's copy, never the club's list.
  `EditRulesModal.test.jsx` "asks "Make your own copy?" on Save while the club's list is live,
  then edits the copy". Sharing with the club after Save is the usual path
  ([new-look](new-look.md) NL-16's club half). No step here, so this spec never touches the
  club's list.
- Reset All to Defaults after a bulk edit took a built-in out: the built-in comes back
  (`useRulesEditor.js`). `apps/zoom-app/src/components/EditRulesModal.test.jsx` "brings back a
  built-in it took out on Reset All to Defaults, and Save then leaves it shown".
- What the Worker does with a read: the session, the `roles_ai` flag (404 when off), Pro (402
  for an account without it, whatever the client says), the minute limit and the day count
  shared with agenda reads (6 a minute and about 50 a day together, AC-18), the file types and
  5 MB, the document converter, a document in the format sent back with no model and no day
  count, Workers AI then OpenRouter, the cleaning of the model's answer (at most 60 roles, names
  of at most 60 characters, times from 1 s to 24 h and rising, Break and repeats dropped, the
  user's spelling kept: AC-20), and that nothing read reaches KV, the logs or analytics (AC-19).
  All in `worker/roles-import.test.js`. RB-06 to RB-09 prove the real models from the `zoom.`
  host. Dev runs with ENTITLEMENT_ENFORCE "0", so no step sees the 402.
- A failed AI read (AC-13): the model unavailable, the day's reads used, no roles found; the
  message shows and the text stays. `e2e/zoom.roles-bulk-edit.spec.js` "Pro: a failed AI read
  (…) says so, keeps the text and changes nothing (AC-13)" and `RolesBulkEdit.test.jsx`. Forcing
  it here would spend the account's day of reads.
- A file the app cannot use (AC-11): a type it does not take, over 5 MB, a scanned PDF, no roles
  found. `e2e/zoom.roles-bulk-edit.spec.js` "Pro: a file the app cannot use says which, sends
  nothing and changes nothing (AC-11)", `rolesImport.test.js` and `worker/roles-import.test.js`.
- `roles_ai` or `pro` off (AC-17): no AI control, and the format still works.
  `e2e/zoom.roles-bulk-edit.spec.js` "…: no AI control shows, even for Pro, and the format works
  (AC-17)" and `RolesBulkEdit.test.jsx`; NL-31 sees it with `pro` off in design B. Not worth a
  redeploy of today's panel.
- A picture pasted into the box, and a file dropped on the dialog: `RolesBulkEdit.test.jsx`. The
  paste works as the agenda's, which [agenda-import](agenda-import.md) IM-13 proved in the
  client; whether Zoom's panel takes a drop at all is untested, as for the agenda.
- A tall picture cut into bands: `e2e/zoom.roles-bulk-edit.spec.js` "Pro: a tall photo goes as
  overlapping bands, and the review says to check each role (AC-10)". The fixture card is wider
  than tall; [agenda-import](agenda-import.md) IM-11 proved the bands in the client.
- A Word or PDF file whose text is in the simple format: the Worker converts it and, when the
  text is in the format, sends it back with no model (`worker/roles-import.test.js`, with the
  converter stubbed). There is no fixture for it here, so what the real converter makes of such
  a file is unchecked: it may turn a `#` line into a heading, and the file then goes to the
  model.
- How well the models read: answers vary. RB-06, RB-08 and RB-09 say which rows must be there
  and log the rest.
- The file dialog on Windows and the mobile clients: as for the agenda's upload (agenda-import's
  Not covered).
- The web app's Bulk edit roles: its own `EditRulesModal.jsx`, with
  `apps/web/src/components/EditRulesModal.test.jsx` and `e2e/web.roles-bulk-edit.spec.js`.
- Reviewed against the preset-switch rename (`fix/rename-preset-switch-functions`, 2027-01-01):
  `useRulesEditor.js` now calls `switchToClubPresets` and `switchToPersonalPresets` (renamed from
  `useClubPresets` and `usePersonalPresets` in `clubPresets.js`; plain functions, never hooks)
  from the same two handlers behind the club / Mine tabs. Nothing the editor shows or stores
  moves, so no step moves; not rerun. `apps/zoom-app/src/components/EditRulesModal.test.jsx`
  "moves between the two lists without losing either" stands in.
