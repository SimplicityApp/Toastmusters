---
id: settings-move
title: Settings come along when the Zoom app moves to its new address
status: current
covers:
  - apps/zoom-app/src/utils/settingsMove.js
  - apps/zoom-app/src/components/SettingsMoveScreen.jsx
  - packages/shared/settingsMove.js
  - worker/settings-move.js
automated:
  - e2e/zoom.settings-move.spec.js
  - apps/zoom-app/src/utils/settingsMove.test.js
  - worker/settings-move.test.js
  - packages/shared/__tests__/settingsMove.test.js
needs:
  - dev deployed (SM-02 to SM-04), or production released and not yet activated (SM-01)
  - the test device signed in and the app approved (an identified account)
  - for SM-02 on dev, a device with nothing stored on the new address (see Setup)
verified_at: ae5d721
verified_on: 2026-12-21
---

# Settings come along when the Zoom app moves to its new address

## Purpose
The December 2026 release moves the Home URL from `zoom.timer(-dev).simple-tech.app` to
`zoom.timer(-dev).toastmusters.com`. Browser storage belongs to an origin, so without help
every organizer would open the new address to the default roles and an empty agenda, and
read it as the app having lost their setup. The old address keeps a copy of the user's
settings on the server under their Zoom user ID; the new address reads it back once, on a
device's first open (`docs/DOMAIN_MIGRATION.md`, Phase 2b). This spec catches what only the
real client shows: the session token and the request from inside Zoom's webview, the hold
screen, and the app coming back working after a `location.reload()` inside Zoom. The notices
for what the move misses are panel UI and stay with Playwright
(`e2e/zoom.settings-move.spec.js`).

## Setup
- Fixture copy, for SM-02. Find the test account's uid (its `seen:zoom:<uid>` or
  `profile:zoom:<uid>` key in dev PROFILES), then write:
  `$S/w.sh kv key put --env dev --binding PROFILES --remote "move:zoom:<uid>" '<json>'` with
  `{"v":1,"savedAt":<now ms>,"settings":{"toastmaster_role_rules":"{\"Move Check\":{\"green\":30,\"yellow\":45,\"red\":60,\"graceAfterRed\":15}}","toastmaster_agenda":"[{\"id\":\"m1\",\"name\":\"Ada Lovelace\",\"role\":\"Move Check\",\"rules\":{\"green\":30,\"yellow\":45,\"red\":60,\"graceAfterRed\":15},\"completed\":false}]"}}`.
  Delete it at the end of the run.
- A device with nothing stored on the new address. In production after activation, any
  computer's first open there. On dev, the test Mac has used `zoom.timer-dev.toastmusters.com`
  since 2026-12-09: with Zoom quit, move that origin's folder out of
  `~/Library/WebKit/us.zoom.xos/WebsiteData/LocalStorage/<store>-kgpoX2A6TY2BvdctzK9iw-*/`
  (the folder whose `origin` file names the host) to a backup, and move it back after SM-04
  with Zoom quit again. Say so in chat before the run.

## Steps

### SM-01 · auto · The old address keeps the copy current
Do: on production before activation (Home URL still `zoom.timer.simple-tech.app`), open the
Timer in a meeting; then change one timing rule and close the panel.
Expect: a `PUT /api/zoom/settings-move` answered 200 within a few seconds of the open, and
another after the change (within ~2 s, or on close). The shell carries
`<meta name="tt-settings-move" content="save">`.
Evidence: `$S/w.sh kv key get --binding PROFILES --remote "move:zoom:<uid>"` holds the
account's `toastmaster_role_rules` with the changed rule and no `toastmaster_reports`;
PostHog `settings_move_saved` once for the device; request log.

Note (2026-12-16, production, Zoom for Mac; test-runs/2026-12-16-prod-settings-move-sm01): SM-01
passes on master e2dd0dd (#252, Worker version 5cc6f679), before activation. The copy was saved
2 s after the open, held 11 keys and no `toastmaster_reports`, and expires in 120 days.
`settings_move_saved` was sent once. The rule change used the account's own `TEST` role
(green 1:30 → 1:35, then back), and each Save reached KV within 3 s
(`PUT /api/zoom/settings-move` 200, beside the Pro profile `PUT /api/profile`). A read made right
after a write can return KV's cached value for up to about 60 s. `wrangler tail` missed the PUT
made on the cold open but logged both PUTs from the Saves.

### SM-02 · auto · A first open at the new address waits, brings the settings over and reloads
Do: with the fixture copy written (including `"toastmaster_preset_source":"personal"`) and
nothing stored on the new address, open the Timer.
Expect: "One moment…" for about a second, then the timer. On an account without Pro sync, the role picker offers "Move Check"
and AGENDA shows "Ada Lovelace". On an account with Pro sync (the test device, through
Claude Test Club), the synced keys come back from its profile after the reload, so check a
key that is not synced instead: Edit timing rules shows "Mine" active, not the club's list.
Evidence: PostHog `settings_move_restore` with `outcome: restored` and `settings_count` the
number of fixture keys, plus two `$pageview` a second apart (before and after the reload).
`wrangler tail` misses a cold open's API calls; PostHog stands in.
Note (2026-12-15): Pro sync wins over the copy for synced keys because the restored values
carry no sync timestamps. For a current Pro user the profile is their own latest settings;
a lapsed Pro user would get a stale profile over a fresher copy (none in production today).
Note (2026-12-20, production on a95bc21, launch day; test-runs/2026-12-20-launch-step3-prod): SM-02 passes for
real, on the owner's Mac, which had never stored anything on `zoom.timer.toastmusters.com`. The copy
(`move:zoom:<uid>`, 14 keys, saved 2026-12-17) came back: "One moment…" at +1 s, the timer at +3 s, PostHog
`settings_move_restore` `outcome: restored`, `settings_count: 14`, with two `$pageview` a second apart. The old
look (`toastmaster_new_look_choice` "old") and the owner's own role TEST were there. SM-03 and SM-04 pass too
(green on the video at 1:35; a reopen after Close current app showed the timer at once).

### SM-03 · auto · After the reload the app works in Zoom as on any open
Do: start a speech as Ada Lovelace (Move Check) and let it run past 30 s.
Expect: the card reaches the video and turns green at 0:30; no "not connected" or "outside
Zoom" notice, and no move notice above the tabs.
Evidence: screenshot of the video at 0:30; `Zoom SDK configured` in the debug panel after the
reload; `timer_started` in PostHog.

### SM-04 · auto · The next open asks nothing
Do: close the panel and open the Timer again.
Expect: the timer at once, no hold screen; no `GET /api/zoom/settings-move`.
Evidence: request log.

### SM-05 · auto · Zoom for Windows
Do: SM-02 to SM-04 on machine B, in production after activation (B is a guest of the dev app,
so it has no account to look a copy up by on dev).
Expect: as on the Mac.
Evidence: `b.sh js` reads `toastmaster_settings_move`; request log.
Note (2026-12-15, dev, B as a guest; test-runs/2026-12-15-settings-move-windows): the parts dev
allows pass on Zoom for Windows. To fake a first open, clear B's storage for the new address
over DevTools with writes blocked on the closing page
(`Storage.prototype.setItem = function () {}; localStorage.clear(); location.reload()`): without
the block the closing page writes its keys back. Then the hold screen shows, the guest is
skipped (`{"state":"skipped","reason":"not_identified"}`), a later JS reload keeps
`zoom-launch` = `client` and the guest notice, and the SDK still reaches Zoom (Preview and Clear
Background raise Zoom's background prompts). A restore with a copy still needs production.
2026-12-20: not run on launch day, machine B was off the network (SSH timed out). The Mac's run above covers the
restore itself; Windows is the part still open.
2026-12-21 in production on ae5d721 (test-runs/2026-12-21-launch-machine-b-prod/run.md): SM-02 to SM-04 pass
on Zoom for Windows. B had no copy (PROFILES 404), so the restore came back `none` with the "New
address… set them up again" notice: "One moment…" at ~+2 s, the timer at ~+8 s; START drove the
video; a reopen had no hold screen; `settings_move_restore` (none) reached PostHog through the relay.
Before the app loaded, Zoom showed its own "You are about to add Toastmasters Timer" consent page,
because the December version added scopes: an account that approved the app before sees it once.
A restore with a copy is still proven on the Mac only (2026-12-20).

## Not covered
- Reviewed after the runs (2026-12-15): the hold screen now says only "One moment…" (it was "Bringing your settings over…" over "Toastmusters Timer has a new address."), because every first open sees it, a new user or a guest too. Wording only; `e2e/zoom.settings-move.spec.js` ("a first open waits…") stands in. Not rerun.
- 2026-12-15 on d7d4385 (dev f70b1ed6, Zoom for Mac): SM-02 to SM-04 pass (test-runs/2026-12-15-settings-move/run.md). SM-01 and SM-05 run only in production: SM-01 passed there on 2026-12-16 (e2dd0dd, see its note). SM-05 waits for activation.
- A lapsed Pro user whose stale profile beats the fresher copy (see SM-02's note).
- The notices (old address: "past reports won't come along"; new address: "couldn't come
  along", "may be missing") and the skip for an account Zoom does not identify: panel UI and
  logic, proven by `e2e/zoom.settings-move.spec.js` in Chromium and WebKit and by the unit
  tests.
- SM-01 on dev: the dev Home URL left the old host on 2026-12-09, so nothing loads the old dev
  address in Zoom. It runs in production between the release and activation
  (`docs/DOMAIN_MIGRATION.md` activation checklist).
