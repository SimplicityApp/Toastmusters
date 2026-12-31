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
directory `$S` below). They run on one of two backends behind the same commands (§3a). Project facts — hosts, Worker name, KV ids, CLI, test plans — are in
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
$S/start-run.sh <short-name> "<plan, branch, deployed version, gate value>" --kv <dev PROFILES namespace id>
```
One call: new run folder, backend detection (§3a), preflight (prints only what is not ✅; fix every
❌), `tail.sh` and `caffeinate -d -t 14400` in the background, then a probe that the capture is live
(wrangler tail can take 30 s to connect; the probe waits up to 45 s). Zoom is not needed yet. It is
`new-run.sh` + `preflight.sh --no-zoom` + `tail.sh` + `caffeinate` + `probe.sh`, which still work alone.
`$S/end-run.sh` stops the helpers (add `--quit-zoom` for the last step of §6).

Zoom not running, or no meeting open, is **not a user step**: run `$S/zoom-up.sh`. It
launches Zoom, starts the test meeting (`ZOOM_TEST_PMI` from `meeting.local`, gitignored, or
Zoom's Start Meeting shortcut) and waits for the meeting window. Then open Toastmasters Timer
from Apps with the per-step loop below. Ask the user only when it exits 2 or a snap shows a
Zoom sign-in screen or an app authorization prompt. Before the first click, say once in chat
that you're taking the Mac (and the Windows PC, when machine B is in the run), then run
`$S/claim-mac.sh`. On the orca backend input goes to Zoom's window in the background and the
user's keyboard and pointer stay theirs, so it returns at once. On the cliclick backend it waits out
the rest of a 60 s notice, measured from the Mac's idle time: a user who has been away for 60 s or
more costs no wait (`CLAIM_AWAY=1` when they said they're away). The run hands the Mac back by
quitting Zoom at the end (§6).

Machine B (always the Windows `b.sh` path, whatever the Mac backend is), when the plan has B's steps: `$S/b.sh ping` (fix what it reports), `$S/b.sh awake 4`,
then `$S/b.sh join` once A's meeting is open. B joins by the PMI in `meeting.local`; without
one, pass the number of A's instant meeting: `$S/b.sh join <number>`.

`start-run.sh` starts the Worker log (`tail.sh`, auto-reconnects) and `caffeinate -d -t 14400`
(keeps the display on; also request keep-awake (`request_keep_awake`, `until: "session_idle"`)
if the tool exists. A sleeping Mac killed the first run for two hours). Started by hand instead,
run each with `run_in_background: true` and confirm the capture with `$S/probe.sh` before any step
whose proof is a request.
Write run artifacts only under `test-runs/` — never the scratchpad, which is wiped when the
session restarts.

## 3. The per-step loop

Every call you make costs a model turn (5–20 s), the helpers themselves under 2 s, so the loop is
built to spend as few turns as possible: **one call per click, one Read per look, one log call per
step group.**

1. `$S/snap.sh <step>-<what> [x y w h]` → Read the returned `.view.png`. (`$S/zoom-front.sh` first
   only on the cliclick backend, when another app may be covering Zoom.)
2. Act with `act.sh`, using the spot you read off the view image:
   `$S/act.sh <view.png> <vx> <vy> <next-name> [--activate] [--wait-req REGEX | --wait-text TEXT |
   --wait-window TITLE] [--settle SECS] [--region x y w h] [--reqs N] [--log TEXT]`.
   It converts the spot to screen points (never eyeball-scale: view pixels are not screen
   points, `to-pt.sh` does the Retina × downscale × offset arithmetic), clicks, waits, re-snaps,
   writes a ▶️ line to `run.md` and prints **only the final `.view.png`**. Read it and judge.
   - Wait for the thing the click causes, don't `sleep`: `--wait-req 'POST /api/club/sync'` waits
     for that Worker request in the tail (`waitfor.sh req`), `--wait-text` / `--wait-window`
     for what Zoom shows. With neither it pauses `--settle` (0.7 s). A wait that times out is
     logged in `run.md` and shown as ⚠️, not fatal.
   - `--activate` in the Zoom panel when a first click only highlights; never on dropdowns/toggles.
   - Exit 3 = **nothing was clicked**: the user is using the Mac (a cliclick click while Zoom is
     not frontmost), the 60 s notice was not given (see §3a), or the point is outside Zoom's
     window. Stop, say what you were about to do, and wait for them to hand it back. Never "fix"
     it by forcing Zoom to the front mid-task, and never fire a test click at arbitrary
     coordinates (a click at 10,10 opens the Apple menu). Exit 4 = **orca gave no clear answer
     and the click may have landed** (timeout, no reply, unreadable reply, an error code other than
     `background_unavailable`/`window_stale`/`window_not_found`, or the second click of
     `--activate` failed): never click again and never fall back; look at a snapshot, then decide.
   - Typing (`cliclick t:`, `cliclick kp:`) has no guard of its own, and it is the same on the orca
     backend: `cliclick` always goes to the user's real keyboard and whatever app is frontmost.
     Before any `cliclick` typing, check the frontmost app yourself (`frontmost_app` from
     `_env.sh` must print `zoom.us`) and that the 60 s notice was given (`claim-mac.sh` on the
     cliclick backend, or the Mac idle). On the orca backend prefer `ax.sh click`, which goes to the
     window in the background. `scroll.sh` has the click guards
     (frontmost app, notice, point inside the window) on both backends.
   - The pieces still work alone: `to-pt.sh <view.png> <vx> <vy>` → `X,Y`, `click.sh X,Y
     [--activate]`, `cliclick t:"text"` (guard it yourself, above), `cliclick kp:return`, `$S/scroll.sh X,Y -10`.
3. **Prefer evidence that doesn't depend on reading pixels:** `$S/reqs.sh 5` (route + status),
   the club/state API, `localStorage` via a page script, KV (`$S/w.sh kv key get …`; allow
   ~60 s after a write — reads are cached).
4. Log the verdict before the next step *group*, not after every look: several lines in one call,
   `printf '%s\n' "✅ Step 3 — what you saw, with the numbers" "✅ Step 4 — …" | $S/log.sh`
   (a single argument still works), and `$S/reqs.sh 6 --log` or `act.sh --reqs 6` for the
   server lines. A run that dies mid-way must still show what passed: act.sh already logged
   what it did, so the trail never has a hole.

### 3a. Two backends, one interface

`snap.sh`, `click.sh`, `act.sh`, `waitfor.sh` and `claim-mac.sh` choose a backend themselves:

| | `orca` (default under Orca) | `cliclick` (fallback) |
|---|---|---|
| Picked when | `orca computer capabilities` answers with click + background input | otherwise, or `ZT_BACKEND=cliclick` |
| Look | screenshot of Zoom's own window (works while another app covers it) at 1x | `screencapture` of the display (full-res png + ≤1600 px view) |
| Click | into the window in the background; no raise, no pointer move | `cliclick`, only if Zoom is frontmost and the notice was given (exit 3 otherwise) |
| Element clicks, waiting on text | `ax.sh click "Start"`, `ax.sh find`, `ax.sh tree`, `waitfor.sh text` | not available (`ax.sh` exits 5): use `snap.sh` + `act.sh` |
| Before the first click | none | rest of the 60 s notice, minus the Mac's idle time |

The choice is made once per run (`test-runs/.bin/backend`, cleared by `new-run.sh`);
`ZT_BACKEND=orca|cliclick` forces one. If an orca snapshot fails, that call falls back to
`screencapture` and says so on stderr. A click falls back to `cliclick` only when it is certain
orca did not click: orca's error code is `background_unavailable` (nothing was sent), or the app has
no window for it. That fallback
moves the user's real pointer, so it needs the same frontmost-Zoom guard and the 60 s notice as
the cliclick backend: `claim-mac.sh` on the cliclick backend stamps the run, and so does an idle Mac
(60 s or more) or `CLAIM_AWAY=1`. The orca backend's `claim-mac.sh` stamps nothing, so on an
occupied Mac the fallback is refused (exit 3) instead of moving the pointer. `window_not_found` /
`window_stale` mean the cached window, so the point, may be wrong: exit 3, nothing clicked, take a
new snapshot. Anything else (`action_timeout`, `accessibility_error`, `window_not_focused`, an
unknown code, a bare `ok:false`, a timeout, no reply, an unreadable reply) may have clicked: exit 4,
never a fallback. A region snapshot (`snap.sh <name> x y w h`)
always uses `screencapture`: it is how to get exact pixels, e.g. colours on the video. The app is
`ZT_APP` (default `zoom.us`), the window `ZT_WINDOW` (default `Zoom Meeting`).

Use `ax.sh` for Zoom's own chrome (meeting toolbar, More → Apps, dialogs, the Marketplace list) when
the element is in the tree; it needs no screenshot and no coordinates. Zoom does not expose every
element (gotchas.md: some popovers), and the sidebar app is a web view, so look at the tree once
(`ax.sh tree`, `ax.sh find <text>`) before relying on it, and use `act.sh` where an element is missing.
`ax.sh click` follows `click.sh`'s reply rules (one shared function): exit 3 = nothing clicked
(`background_unavailable`: it never falls back to cliclick, use `snap.sh` + `act.sh`; or the window is
stale: look again), exit 4 = unclear, it may have clicked, never click again (also when the second
`--activate` click fails after the first landed), exit 5 = no tree on the cliclick backend.

Which window `zt_orca_window` returns: the `list-windows` entry titled `ZT_WINDOW`, else the first usable
one. When `list-windows` is empty it asks `get-app-state` (window `--window-index` 0 to 5 if the answer is
not the wanted title) and says on stderr which window it kept when none matches. Not proven until a real
Zoom run: which window `get-app-state` answers without a selector, whether `--window-index` counts from 0
or 1, and what id that window carries. Check `lastwin.json` and the stderr line against the meeting window
before the first click.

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
| Zoom client (sidebar app, video, Zoom dialogs) | `snap.sh` + `act.sh` (orca or cliclick, §3a) | The only way to test the SDK bridge and the real video frame |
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
- Stop your background helpers with `$S/end-run.sh` (or by hand: `pkill -f "caffeinate -d -t 14400"`,
  `pkill -f tail.sh`) — mention that a stopped capture is intentional when its notification arrives.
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
