# Toastmusters Timer

Monorepo: Zoom app (`apps/zoom-app`), marketing + web app (`apps/web`), Table Topics
(`apps/table-topics`), shared code (`packages/shared`), API (`api`), Cloudflare Worker (`worker`).
Dev is the `dev` branch, production is `master`.

## Commands
- `npm test` — vitest across all projects
- `npm run test:e2e` — Playwright (`e2e/*.spec.js`, plain browser, Zoom SDK mocked). The Zoom
  specs run twice, in Chromium (`zoom`) and WebKit (`zoom-webkit`): Zoom shows apps in Chromium
  on Windows and WKWebView on macOS. First run: `npx playwright install chromium webkit`.
- `npm run test:specs` — validate the Zoom-client specs (below)
- `npm run cf:deploy:dev` — build and deploy the dev Worker

## Tests: four layers, keep all of them current
| Layer | Where | Proves |
|---|---|---|
| Unit | `*.test.js` beside the code | logic |
| Web e2e | `e2e/*.spec.js` | UI in a plain browser: Chromium, and WebKit too for `zoom.*` |
| Zoom-client specs | `e2e/zoom-client/*.md` | the real Zoom client: SDK bridge, real video, Zoom dialogs |
| Reviewer plan | `docs/ZOOM_TEST_PLAN.md` | Marketplace reviewers only; a subset, not our source of truth |

The build publishes the reviewer plan at `https://www.toastmusters.com/test-plan`. Reviewers can't
open this repository: give them that address, and never link from the plan to another repo file.

On GitHub, `ci.yml` (unit tests, specs, build) runs on every PR and after a merge to `dev`;
`e2e.yml` (Playwright) runs on every PR that changes more than docs, and not after a merge.
- Changing a PR's base branch starts neither. After it, push to the PR's branch, or start both by
  hand: `scripts/factory/gh.sh workflow run ci.yml --ref <branch>`, then the same with `e2e.yml`.
  Runs by hand work only once both workflow files are on `master` with their `workflow_dispatch`.
- Merge a release PR (`dev` into `master`) only when E2E is green on its last commit: no test runs
  after that merge.

**Rule: a change that alters user-visible behaviour updates its test in the same PR.** For
anything the real Zoom client shows, that means the matching spec in `e2e/zoom-client/`:

1. Find the spec whose `covers` list contains the file you changed (`INDEX.md` lists them all).
2. Edit its steps to match the new behaviour. Never renumber step IDs.
3. If no spec covers the area, add one from `_template.md` and list it in `INDEX.md`.
4. Run `npm run test:specs`. It fails on malformed specs and dangling `covers` paths.
5. Do not touch `verified_at` / `verified_on` unless you actually ran the spec. Those record a
   real run, not an edit. Whether the change needs that run is the next section; `status: stale`
   means a run was blocked, not skipped.

Read `e2e/zoom-client/README.md` for the spec format. To run the specs against the real Zoom
client, use the `zoom-app-testing` skill; it starts from `e2e/zoom-client/INDEX.md`.
The skill drives Zoom through `orca computer` when Orca's computer use answers (background input,
accessibility tree) and falls back to `cliclick` + `screencapture` otherwise, on the same scripts
(`ZT_BACKEND=orca|cliclick` forces one; details in its SKILL.md §3a).
`.githooks/pre-push` blocks a push when code a spec `covers` was committed after the spec was
last edited ("drift"). Review the spec against the change and commit it; don't bypass with
`--no-verify` to get around it. Before a release, run `npm run test:specs -- --stale --strict`
and rerun any spec it lists (changed since last real run).

## When a change needs the real Zoom client
A run in the real client takes the user's Mac, so run a covering spec there only when the change
reaches the Zoom-only surface. That is more than a call to the Zoom Apps SDK:
- **The SDK bridge**: a call to the SDK (`apps/zoom-app/src/utils/zoomSdk.js` and its callers),
  or a change in what a call is given or when it runs: the card image, a badge, the colours and
  thresholds that reach the video, the tick that pushes them, FINISH and RESET.
- **Zoom's embedded browser**, where it differs from Chrome: the clipboard, a pasted file or
  picture, the file dialog, drag and drop, opening a link (Zoom's Domain Allow List), a request
  from the page to another host (Zoom for Windows blocks any host that is not on that list,
  #195), `confirm` and `alert`, sound, the camera.
- **How the app loads and signs in inside Zoom**: the Worker's `zoom.` host, its routing and
  headers, the app context and session token, OAuth and app authorization, the app's
  capabilities, the `/zoom` build and its base path.

Judge by what the changed lines reach, not by the file: a covered file that imports the SDK can
change without touching any of this (`TimerContext.jsx`'s agenda import functions, for one).
Anything else (logic, data, wording, an ordinary panel change) is proven by unit tests and
Playwright, which mocks the SDK. Then still review each covering spec against the change and fix
its steps, add a note naming the Playwright test that stands in for each moved step, and leave
`verified_at`, `verified_on` and `status` alone. The release check above gives those specs their
real run, so a batch of such changes costs one Zoom session. If you can't tell which side a
change is on, say which item might apply and ask; a factory station, which can't ask, runs it.

## Definition of done
A change is done when all of these hold, not when the code compiles:
1. `npm test`, `npm run test:e2e` and `npm run test:specs` pass.
2. If the change reaches the Zoom-only surface (above), every Zoom-client spec whose `covers`
   includes a changed file ran in the real Zoom client (`zoom-app-testing` skill) against this
   branch deployed to dev. Its `test-runs/<run>/run.md` shows each step ✅, or ⏭ for a `human`
   step with the reason. Run it yourself right after implementing; don't stop to ask whether to
   test. If it doesn't, each such spec carries the review note above instead.
3. The PR body follows `.github/pull_request_template.md` and links the run, or says which
   Playwright tests stood in and why no real run was needed.

Stop short of step 2 only when blocked: the Mac is in use, Zoom wants a sign-in or app
authorization, or the deploy fails. Then set the spec's `status: stale`, write what blocked it
under "Not verified" in the PR, and label the PR `needs:zoom-test`.

## Standing approvals
Do these without asking when they are part of finishing a change:
- Deploy the current branch to dev (`npm run cf:deploy:dev`). Workers Builds restores `dev`
  on its next push.
- Start Zoom and a test meeting (`zoom-up.sh`) and drive the Zoom client for the specs.
- Flip `ENTITLEMENT_ENFORCE` / `FLAGS_FORCE` on dev for a spec's `needs`; restore them when
  the run ends.
- Create branches, commit, push a branch other than `dev`/`master`, open a draft PR, set the
  factory labels.

Before the first click in the Zoom client, say once in chat that you're taking the Mac, then
run `claim-mac.sh`: no wait on the `orca computer` backend (background input, the user's pointer
stays theirs), and on the `cliclick` fallback only what is left of 60 seconds after the Mac's idle
time (none if the user said they're away). When the run ends, quit Zoom
(`zoom-down.sh`) and say the Mac is free again: a closed Zoom is how the user knows the run
is over. If `click.sh` refuses because Zoom
isn't frontmost, the user is on the Mac: stop and wait for them.

Still ask before: merging, anything on `master` or production, deleting data, sending
messages, Stripe, and the skill's human-only list.

## Factory
Issues move through labels: `factory:ready` → `plan:review` → `plan:approved` →
`needs:zoom-test` → `ready-for-review`. `/factory <n>` runs the next station and stops at a
human gate. Read `.factory/README.md` before working on a `factory/` branch.

## Deploys (Cloudflare Workers Builds)
Only `toastmaster-timer` (master) and `toastmaster-timer-dev` (dev) are Git-connected.
Workers Builds forces every `wrangler deploy` in a build to that name, so never add a second
`wrangler deploy` to a build command. Table Topics is served from the timer Worker under
`/tabletopics`.

## Environments
Dev web `https://www.timer-dev.simple-tech.app`, Zoom host `zoom.timer-dev.toastmusters.com` (the dev
app's Home URL since 2026-12-09; `zoom.timer-dev.simple-tech.app` still serves it). Production: web
`https://www.toastmusters.com`, Zoom host `zoom.timer.toastmusters.com`.
`www.` is the website; the `zoom.` host routes every path to the sidebar app. On dev,
`ENTITLEMENT_ENFORCE` is `0` and `FLAGS_FORCE` is `"0"` (every release flag off) by default. Facts and ids for test
runs live in `.claude/skills/zoom-app-testing/references/toastmusters.md`.

## Never
- Read `.env`.
- Leave `ENTITLEMENT_ENFORCE: "1"` set on dev after a test run without asking; it refuses sync
  for other dev testers.
