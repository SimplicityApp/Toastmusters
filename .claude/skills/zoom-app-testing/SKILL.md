---
name: zoom-app-testing
description: Drive the real Zoom desktop client (plus the web app and Worker logs) to run Toastmusters Timer manual test plans end to end, with screenshots and a timestamped run log as proof. Use this whenever the user wants to test, verify, QA, smoke-test or "click through" the Zoom app or a feature on dev/staging inside Zoom — e.g. "test the dev branch in my Zoom client", "run the club pro test plan", "check the badge on real video", "verify FINISH uploads", "automate the manual testing" — even if they don't say "skill" or name cliclick. Also use it unasked right after implementing a change that touches files a Zoom-client spec `covers` and reaches the Zoom-only surface (CLAUDE.md, "When a change needs the real Zoom client"): running those specs is then part of done, not a separate request. A change that reaches none of it gets Playwright and a review note instead, not a Zoom run. Also use it to plan which steps of a test plan can run unattended versus which need the user.
---

# Zoom app testing (Toastmusters Timer)

You are standing in for a human tester: moving the real mouse in the Zoom client, reading
screenshots, and proving each result from the server and the device. The user will review
your work later — often after you've run unattended — so **the run log is the deliverable**,
not your chat messages.

Everything here was learned the hard way in a real run (see `references/gotchas.md`). Read
that file before your first click in a session; it saves roughly an hour of recovery.

Scripts live in `.claude/skills/zoom-app-testing/scripts/` (call them by full path; call that
directory `$S` below). Project facts — hosts, Worker name, KV ids, CLI, test plans — are in
`references/toastmusters.md`.

## 0. Start from the specs in the repo

The source of truth for *what to test* is `e2e/zoom-client/` (read its `README.md` for the
format, then `INDEX.md`). Pick the specs the user asked for, or those whose `covers` files
changed in a way that reaches the Zoom-only surface (CLAUDE.md); before a release, every spec
that `npm run test:specs -- --stale` lists. Steps are already tagged `auto`/`human`. Honour
each spec's `needs` (deploy, gate value) in preflight. If the code and a spec disagree, say so
in the run log and fix the spec in the same branch; don't test from memory. After a run,
update the spec's `verified_at` (git sha tested) and `verified_on`, mark failed specs
`status: stale`, update `INDEX.md`, and run `npm run test:specs`. Use the plan docs below only
for areas `INDEX.md` marks "not migrated".

## 1. Plan before touching anything

Take the specs (or, for not-yet-migrated areas, the plan the user points at, e.g.
`docs/ZOOM_TEST_PLAN.md`) and split every step into:

- **auto** — you can act *and* verify it (Zoom clicks, web app, API, KV, logs).
- **human** — only the user may do it (list below).

Then **reorder** so the human steps collapse into as few sittings as possible — typically
one before (sign-ins, consent, checkout), one in the middle (things that must happen after
your first block, e.g. a Stripe cancel), one at the end. Respect data dependencies (a club
must exist before activation; a "never paid" account must be tested before it checks out).
If the plan has human steps, show the user the order once and get a yes, so they know when
they're needed. If every step is `auto`, start without asking. `references/planning.md` has
the worked Club Pro example.

A step that needs a second participant or account B is **auto** when machine B is set up: a
Windows PC signed in to Zoom as B, driven from this run over SSH with `$S/b.sh`
(`references/machine-b.md`). If `$S/b.sh ping` exits 4, those steps are ⏭ "machine B
offline", not ❌. Signing B in and approving the app as B stay human.

**Human-only, always:** Zoom sign-in and OAuth consent ("Allow" on an app authorization),
typing passwords, entering card numbers on a deployed (non-localhost) host, sending messages
(Zoom chat, WhatsApp, Slack, email), Stripe dashboard/portal cancel or renew, toggling Wi-Fi
(it would cut your own connection), changing System Settings. Pre-approved (CLAUDE.md
"Standing approvals"): deploying the branch to dev, starting Zoom and the test meeting,
flipping `ENTITLEMENT_ENFORCE` / `FLAGS_FORCE` with a restore at the end. Still ask once, as a
list, for KV edits and `club-cli` writes.

## 2. Preflight and start the run

```bash
$S/preflight.sh --kv <dev PROFILES namespace id>   # fix every ❌ before continuing
$S/new-run.sh <short-name> "<plan, branch, deployed version, gate value>"
```

Zoom not running, or no meeting open, is **not a user step**: run `$S/zoom-up.sh`. It
launches Zoom, starts the test meeting (`ZOOM_TEST_PMI` from `meeting.local`, gitignored, or
Zoom's Start Meeting shortcut) and waits for the meeting window. Then open Toastmasters Timer
from Apps with the per-step loop below. Ask the user only when it exits 2 or a snap shows a
Zoom sign-in screen or an app authorization prompt. Before the first click, say once in chat
that you're taking the Mac (and the Windows PC, when machine B is in the run) and wait 60
seconds. The run hands the Mac back by quitting Zoom at the end (§6).

Machine B, when the plan has B's steps: `$S/b.sh ping` (fix what it reports), `$S/b.sh awake 4`,
then `$S/b.sh join` once A's meeting is open. B joins by the PMI in `meeting.local`; without
one, pass the number of A's instant meeting: `$S/b.sh join <number>`.

Then start, each with `run_in_background: true`:
- `$S/tail.sh` — Worker log into the run folder (auto-reconnects).
- `caffeinate -d -t 14400` — keeps the display on; also request keep-awake
  (`request_keep_awake`, `until: "session_idle"`) if the tool exists. A sleeping Mac killed
  the first run for two hours.

Confirm the capture is live with `$S/probe.sh` before any step whose proof is a request.
Write run artifacts only under `test-runs/` — never the scratchpad, which is wiped when the
session restarts.

## 3. The per-step loop

For every step:

1. `$S/zoom-front.sh` if another app may be covering Zoom.
2. `$S/snap.sh <step>-<what> [x y w h]` → Read the returned `.view.png`.
3. Get click points with `$S/to-pt.sh <view.png> <vx> <vy>` — never eyeball-scale; view
   pixels are not screen points (Retina × downscale × region offset).
4. Act: `$S/click.sh X,Y` (add `--activate` in the Zoom panel when a first click only
   highlights), `cliclick t:"text"`, `cliclick kp:return`, `$S/scroll.sh X,Y -10`.
   `click.sh` refuses (exit 3) unless Zoom is the frontmost app. A refusal — or a screenshot
   showing some other app over Zoom — means **the user is using the Mac**: stop, say what you
   were about to do, and wait for them to hand it back. Never "fix" it by forcing Zoom to the
   front mid-task, and never fire a test click at arbitrary coordinates (a click at 10,10
   opens the Apple menu). Typing (`cliclick t:`) has no guard, so check the frontmost app
   yourself before typing.
5. Re-snap and verify. **Prefer evidence that doesn't depend on reading pixels:**
   `$S/reqs.sh 5` (route + status), the club/state API, `localStorage` via a page script, KV
   (`$S/w.sh kv key get …`; allow ~60 s after a write — reads are cached).
6. `$S/log.sh "<✅|❌|⚠️|⏭> Step N — what you saw, with the numbers"` and
   `$S/reqs.sh 6 --log` for the server lines — **immediately**, before the next step. A run
   that dies mid-way must still show what passed.

Long waits (a speech through green/yellow/red): `$S/capture-timeline.sh --start X,Y --region
x,y,w,h 8:blue 36:green 50:yellow 66:red` in the background, then Read the shots.

How long a colour or the readout takes to show on the video (the delay we optimise):
`references/bench.md` — the colour benchmark panel, `$S/bench-capture.mjs` on the Mac,
`$S/b.sh bench-start` on machine B, `scripts/bench/analyze-color-bench.mjs`.

Before calling something a bug, get **client-side** proof too: the server log alone once
missed a request. E.g. an upload is only "stuck" if `localStorage` still holds the entry and
the UI says so; replay the same request by hand to split client fault from server fault.

## 4. Zoom's own dialogs are part of the meeting — answer them

"Allow Toastmasters Timer to access your virtual backgrounds…", "…wants to reset your virtual
background to none", and similar Zoom prompts are normal. Click through (either answer is
fine for the reset one — that flow is covered elsewhere) and continue. Leaving one open
captures input and silently breaks every later panel click. This is different from app
*authorization* consent (OAuth), which stays human-only.

The PostHog "Which club are you from?" survey after FINISH is intentional — dismiss with
**Not now**, don't report it.

## 5. Which surface for what

| Surface | Drive with | Notes |
|---|---|---|
| Zoom client (sidebar app, video, Zoom dialogs) | cliclick + `snap.sh` | The only way to test the SDK bridge and the real video frame |
| Signed-in web session (console, `/account`, uploads) | Claude in Chrome | Reliable clicks, `file_upload`, page JS; uses the user's own cookies |
| Second device / guest | built-in browser pane | Separate cookies. **Hidden pane = 0×0 viewport: clicks fail**; use navigate + page JS only |
| Second Zoom participant (account B) | `b.sh` → Windows PC | `references/machine-b.md`. `b.sh snap` + `to-pt.sh` + `b.sh click`, same loop as on the Mac; `b.sh js` reads B's page when the DevTools port is up |
| Server truth | `reqs.sh`, `w.sh`, `club-cli` | Assertions, not navigation |

The Zoom web client cannot run Zoom Apps, so a second Zoom *participant* needs a second
computer: machine B. A step that only needs a second *device* (a voting link, the web
console) still runs in the browser pane. Machine B is Zoom on Windows, which shows the app in
Chromium, so its steps also cover Windows Zoom.

## 6. KV edits and teardown

Before editing any record: save it (`w.sh kv key get … > $RUN/<name>-backup.json`), log the
edit, and restore from the backup when the step is done. At the end:

- Append a `## Summary` to `run.md`: failures (with cause if traced), findings, passed steps,
  not-run steps and why, anything left changed (gate value, test data).
- Stop your background helpers (`pkill -f "caffeinate -d -t 14400"`, `pkill -f tail.sh`) —
  mention that a stopped capture is intentional when its notification arrives.
- Remind the user of anything still flipped (e.g. `ENTITLEMENT_ENFORCE: "1"` refuses sync for
  other dev testers) and ask before reverting/redeploying.
- **Quit Zoom last:** on machine B first (`$S/b.sh quit`, then `$S/b.sh down`), then
  `$S/zoom-down.sh`, which ends the test meeting and quits the client. A closed
  Zoom is the user's signal that the run is over and the Mac is theirs again; left open, they
  can't tell whether to wait. Then say so in chat in one line ("Zoom test finished — Zoom is
  closed, the Mac is yours."). Do this however the run ended (pass, fail, blocked), except
  when it paused because the user took the Mac: leave Zoom as it is then, since the run
  resumes.

## 7. Reporting back

Open with one line saying the run is over and Zoom is closed. Link `test-runs/<run>/run.md`.
Lead with what failed and why, then findings, then what passed
in one line, then exactly what you need from the user next. Don't restate the whole log.
