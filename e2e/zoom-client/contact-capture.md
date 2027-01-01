---
id: contact-capture
title: Zoom email and name capture (#83)
status: draft
covers:
  - apps/zoom-app/src/components/ContactCapture.jsx
  - apps/zoom-app/src/components/ContactCaptureCard.jsx
  - apps/zoom-app/src/utils/contactCapture.js
  - apps/zoom-app/src/utils/zoomSdk.js
  - worker/contact.js
  - worker/user-data.js
automated:
  - apps/zoom-app/src/components/ContactCapture.test.jsx
  - apps/zoom-app/src/utils/contactCapture.test.js
  - worker/contact.test.js
  - worker/user-data.test.js
  - worker/zoom-webhook.test.js
needs:
  - dev deployed, contact_capture flag on (dev FLAGS_FORCE=1)
  - authorize and onAuthorized in the dev app's API list
  - wrangler access to the PROFILES KV namespace (dev)
  - in a meeting, an account that has not approved the updated scopes
  - since plan 13, FLAGS_FORCE "1" also turns on `new_look` (design B); these steps are written for
    today's panel, so wherever they say "1", deploy "1,new_look=0" ("0" already has it off)
verified_at: never
verified_on: never
---

# Zoom email and name capture (#83)

Migrated from `docs/ZOOM_TEST_PLAN.md` Step 1d (and the contact checks in P1 and Step 5).
The Worker saves `{ email, firstName, lastName, updatedAt }` under `contact:zoom:<uid>` in
`PROFILES` KV from three doors: in-client `authorize`, browser install/re-add, web sign-in.
Read the record with
`npx wrangler kv key get --binding PROFILES --env dev --remote 'contact:zoom:<uid>'`;
delete it to start over. Find `<uid>` with
`npx wrangler kv key list --binding PROFILES --env dev --remote --prefix 'contact:zoom:'`
(key names only), or from the `uid` in the app's session request once `auth-identity` is migrated.

The step the 2026-10-13 run stopped on is CC-00: the dev Marketplace app did not grant
`authorize`, so nothing after it can fire. Run CC-00 first, every time.

## Purpose
Catches a consent flow that never fires or fires mid-speech, a "Stay in touch" card that
nags after Not now, a record that is not saved or not purged on uninstall, and an SDK
`authorize` call the real client rejects (mocked SDKs cannot show this).

## Steps

### CC-00 · auto · Zoom grants authorize and onAuthorized
Do: open the dev app in a meeting, Live tab, open the Debug Panel, read **SDK Status**.
Expect: `authorize` and `onAuthorized` are not in the "Missing" list (27/30 with the three
missing, as on 2026-10-13, means the Marketplace app lacks them: add them under Features →
Zoom App SDK → Add APIs, then re-add the app). If they are missing, stop: CC-02 to CC-08 cannot
fire, because `eligible()` needs `isApiAvailable('authorize')`. Also check the Marketplace:
Features → Surface → **In-client OAuth** is on (it was off until 2026-12-10). The Debug Panel
exists only in builds with `DEBUG_PANEL_ENABLED`; without it, `contact_capture_prompted` in
PostHog shows that `authorize` was called.
Evidence: screenshot of the SDK Status block; the debug log's `Zoom SDK configured` line.

### CC-01 · auto · Browser door saves the contact
Do: after a fresh install or a re-add from `https://www.timer-dev.simple-tech.app/add-to-zoom`,
read the KV key. Reload the success page.
Expect: record exists with your Zoom email and name. The success page's URL is
`/oauth/redirect?welcome=new` (or `?welcome=back`) with no `code`, because the Worker redirects
away from Zoom's landing URL (reauth-landing RL-01), so the reload sends nothing to Zoom and
changes nothing.
Evidence: KV value before and after the reload; the reloaded URL carries no `code`.

### CC-02 · auto · In-client authorize, automatic
Do: delete the KV key and the webview `localStorage` key `tt_contact_capture:<uid>`. Open the
app in a meeting and leave the timer idle.
Expect: about 2.5 s later the app calls `authorize`. Nothing is shown if the scopes were
already approved; otherwise Zoom's consent screen opens. With a speech running, nothing happens
until it stops. `POST /api/zoom/contact` answers 200 and its body carries `redirectUri` (Zoom's
`onAuthorized` echo, else the page address), which the Worker sends back to Zoom. A refusal
logs `Zoom token exchange failed: <status> <error>: <reason>` and
`Zoom contact exchange refused; redirect_uri was …`, and the app backs off a week
(`tt_contact_capture:<uid>` = `{"mode":"auto","nextAt":<now + 7 days>}`, no PostHog event).
Evidence: debug log shows the `authorize` call; `reqs.sh` shows `POST /api/zoom/contact`. A cold
open's requests can miss `wrangler tail`: the dashboard's Workers Logs (Observability, search
`contact`) keep them. On a Mac with Zoom quit, the backoff key is in the dev origin's
`localstorage.sqlite3` under `~/Library/WebKit/us.zoom.xos/WebsiteData/LocalStorage/<uid>-<dev client id>-Shared/`.

### CC-03 · human · Approve Zoom's consent screen
Do: approve the consent screen from CC-02.
Expect: the KV key exists again; PostHog has `contact_capture_prompted` and
`contact_capture_saved`, both `source: auto`.
Evidence: KV value; PostHog events.

### CC-04 · auto · Known contact is not re-asked
Do: close and reopen the app.
Expect: `/api/zoom/session` answers `contactKnown: true`; `authorize` is not called.
Evidence: `reqs.sh` session response; debug log has no `authorize`.

### CC-05 · human · Skip leads to the card
Do: delete the KV and `localStorage` keys, use an account that has not approved the updated
scopes, open the app, let the consent screen open, close it without approving (or wait two
minutes).
Expect: `contact_capture_skipped` (`source: auto`). At the next idle moment a card titled
"Stay in touch with Toastmusters Timer" appears at the bottom with Approve in Zoom, Not now
and a close button. Zoom's screen does not open again by itself, on this load or later ones.
Evidence: PostHog event; screenshot of the card.

### CC-06 · auto · Card hides during a speech
Do: with the card showing, start a speech, then stop it.
Expect: the card disappears at once on start and returns about 2.5 s after the timer stops.
Evidence: screenshots before, during and after.

### CC-07 · auto · Not now snoozes for a week
Do: click Not now (or the close button), then reopen the app.
Expect: card goes; `contact_capture_dismissed` with `source: card`;
`tt_contact_capture:<uid>` is `{"mode":"card","nextAt":<now + 7 days>}`; reopening does not
show the card. Setting `nextAt` to `0` brings it back.
Evidence: `localStorage` value; PostHog event.

### CC-08 · human · Approve from the card
Do: click Approve in Zoom on the card and approve.
Expect: card goes; KV key exists; `contact_capture_saved` with `source: card`; the
`localStorage` key is gone. Skipping Zoom's screen from the card instead pushes the card out
a week.
Evidence: KV value; PostHog event; `localStorage`.

### CC-09 · human · Web sign-in door saves the contact
Do: sign in on the website (Step P1 flow) with the KV key deleted.
Expect: the record exists after sign-in.
Evidence: KV value.

### CC-10 · human · Uninstall purges the contact
Do: remove the app from Zoom (run last, it removes the app).
Expect: `wrangler tail --env dev` logs `Purged user data on deauthorization: <uid>` with
`"contactDeleted":true` and `"mailingDeleted":true`; the `contact:zoom:<uid>`,
`profile:zoom:<uid>`, `move:zoom:<uid>`, `optin:zoom:<uid>`, `optout:zoom:<uid>` and
`maillog:zoom:<uid>` keys are gone (the last three exist only if the user said yes to, opted out
of, or was sent, announcement email).
Billing records (`entitlement:zoom:<uid>`, Stripe links) are kept on purpose.
Evidence: tail output; `kv key get` finds nothing.

Reviewed against #88 (2026-11-01): its `zoomSdk.js` changes are the overlay queue and readout
frame only; nothing in authorize, `onAuthorized` or the contact flow. No step changes.

## Not covered
- Reviewed against the camera size read from `config()` (`Shuhao/count-up-is-the-wrong-size-on-the-video-when-the`, 2026-12-30, #346): in `zoomSdk.js` only what
  is done with the camera size in `config()`'s reply changes. `authorize` and `onAuthorized` are untouched; no step moves. Not rerun.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): in `zoomSdk.js` and
  `useLiveTimer.js` only the count-up's step and largest size change. The authorize prompt and what it sends are untouched; no step moves.
- Reviewed against the privacy policy's note on adding the app again (2026-12-29): only a comment changes in `worker/user-data.js`. CC-10 deletes the same keys, so no step changes. Not rerun.
- Reviewed against email on by default (`feat/email-default-on`, 2026-12-29): `saveZoomContact` (`worker/contact.js`) also stores `optin:zoom:<uid>` (wording `2026-12-default`, `default: true`) the first time it saves a contact with an address, never over an `optout:`, and a failure to store it does not lose the contact. So after CC-01, CC-02/CC-03, CC-08 and CC-09 the key exists beside `contact:zoom:<uid>` without the user pressing anything, and CC-10's purge of `optin:zoom:<uid>` now always has a key to delete. The doors save the contact exactly as before and no step's expected result moves; read `optin:zoom:<uid>` too if you run them. `worker/contact.test.js` ("stores a new contact with an address as opted in by default") and `worker/user-data.test.js` stand in. Not rerun.
- Reviewed against the email switch (`feat/296-email-opt-in`, 2026-12-22, #296): `purgeUserData` (`worker/user-data.js`) also deletes `optin:zoom:<uid>`, the user's yes to email, as part of `mailingDeleted`; CC-10 names the key. The "Stay in touch" card's text now says approving shares the name and address, and that email about new features is a switch of its own; its title and buttons are the same. The capture doors save exactly as before. `worker/user-data.test.js` and `ContactCapture.test.jsx` stand in. Not rerun. The switch itself is [email-updates](email-updates.md).
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `zoomSdk.js` adds `addOverlayTimingListener` (the timing events also go to listeners) and `setReadoutLaneOverride` (null by default, so `readout_lane` decides as before). Only the dev-only bench panel calls them, and it exists only in a build with `VITE_ENABLE_COLOR_BENCH=true`. No SDK call changes what it is given or when; no step moves. Stood in for by `zoomSdk.test.js` ("the readout's own lane (#266)": the override and the listener) and `colorBench.test.js`.
- Reviewed against `fix/uninstall-event-person` (2026-12-21, `worker/zoom-webhook.js` and its tests): only the `app_deauthorized` branch changes, in what it sends to PostHog (`zoom_app_uninstalled` on `zoom:<uid>` with `user_data_retention` and `purge_requested`, plus `zoom_user_data_purged` after a purge). The webhook's answers, the meeting events and the poll cleanup are unchanged, so no step moves; `worker/zoom-webhook.test.js` ("records the uninstall on the user's own person…", "purges the profile…") stands in.
- Reviewed against the mode-switch fix on the same branch (2026-12-22, #266): switching away from
  Timer + Camera now takes effect inside the removal's own turn, so when the user declines Zoom's
  prompt no count-up push held back behind it is left standing on the video. Nothing here
  switches modes; no step moves.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): in `zoomSdk.js` only the redraw of a card already
  up changes. The contact, its consent and the authorize code are untouched; no step moves.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): in `zoomSdk.js` only what
  `handleAppVisibilityChange` keeps about the card changes. The contact, its consent and the authorize code are untouched; no
  step moves.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): in `zoomSdk.js` only
  the eraser and RESET change. The contact, its consent and the authorize code are untouched; no step moves.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): in `zoomSdk.js` only
  taking our own card, count-up or background off reads Zoom's error codes differently. The contact, its consent and the authorize code are untouched; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): in `zoomSdk.js` only
  `setOverlayMode`, `clearPipelinesQueued` and `pushReadoutLayer` change. The contact, its consent and the authorize code are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): in `zoomSdk.js` only
  `setOverlayMode` changes. Nothing about the contact, its consent or the authorize code; no step moves.
- Reviewed against the count-up's own lane (`fix/266-readout-lane`, 2026-12-19, #266): the `zoomSdk.js` change is when the count-up's foreground push runs beside a card change, behind the `readout_lane` flag. The authorize code and contact capture are untouched; no step moves.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): the `zoomSdk.js` change is overlay timing only (card and reset events, readout lag, where each card image came from, Zoom's background check and reads, call errors, the client version from `config()`). The authorize code and contact capture are untouched; no step moves.
- 2026-12-10 (`fix/in-client-code-exchange`): the dev client returned a code silently and the
  Worker's exchange with the bare origin (`https://zoom.timer-dev.toastmusters.com`) got 400
  twice (Workers Logs 10:13:18 and 11:19:55 EST), with In-client OAuth off and then on. The app
  now posts the redirect URI Zoom issued the code for (`onAuthorized`'s `redirectUri`, else
  `window.location.href`, as Zoom's sample does); `inClientRedirectUri` in `worker/auth.js` uses
  it verbatim for the app's own zoom hosts only, and the Worker logs Zoom's error reason. CC-02
  steps updated above. `worker/auth.test.js` (inClientRedirectUri, exchangeZoomCode),
  `worker/contact.test.js` and `apps/zoom-app/src/utils/zoomSdk.test.js` cover the logic; the
  real proof is CC-02 in Zoom, run in `test-runs/2026-12-10-dev-review-ready`.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `zoomSdk.js` gains `repaintClubBadge`, which waits for any push in flight and repaints only a stale badge (the filter frame in Timer Only, the foreground layer in Timer + Camera, never the background); `useLiveTimer.js` calls it when the `pro` flag, the club or its logo changes the badge. None of the contact-capture calls change, so no step moves. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Reviewed against step A1 (`feat/zoom-home-url-both`, 2026-12-09): `worker/contact.js` now exchanges the in-client authorize code with the Home URL the app was loaded from (`zoomAppHomeUrl` in `worker/auth.js`: one of the app's zoom hosts, old or new domain, never across dev and production; else `ZOOM_APP_HOME_URL`), so the Marketplace move to `zoom.timer(-dev).toastmusters.com` needs no deploy at the same instant. The authorize step's redirect is now `https://zoom.timer-dev.toastmusters.com` on dev (the dev Home URL since 2026-12-09). Not run in Zoom: the step needs the owner's consent click (human-only) and the dev app does not grant promptAuthorize. `worker/auth.test.js` (zoomAppHomeUrl) and `worker/contact.test.js` (the moved-host exchange) stand in.
- Meeting polls (#80) added three optional APIs to `zoomSdk.js` and reuse
  `requestZoomAuthorizeCode` for the native Zoom poll. Reviewed 2026-11-15: contact capture is
  unchanged; see [meeting-polls](meeting-polls.md) MP-13, MP-14.
- Zoom clients older than the one that supports `authorize` / `onAuthorized`.
- Accounts where the admin blocks the scopes.
- `openExternalUrl` (2026-12-07): a www.toastmusters.com link now reaches `zoomSdk.openUrl` on the
  apex host (`zoomOpenableUrl`), since Zoom's allow list names only toastmusters.com. Reviewed:
  no step here opens an external link. [new-look](new-look.md) NL-11 and NL-23 prove it, with
  `e2e/zoom.external-links.spec.js`. Not rerun for it.
- Reviewed against announcement email (`feat/announcement-email`, 2026-12-16): `purgeUserData`
  (`worker/user-data.js`) also deletes `optout:zoom:<uid>` (an email opt-out, written by
  `/unsubscribe`) and `maillog:zoom:<uid>` (which announcements were sent, written by
  `scripts/announce.mjs`), each tried whatever happens to the other, and reports them as
  `mailingDeleted`. The contact delete and its order are unchanged; CC-10 now names the extra
  keys and the extra field. Server-side only, reached by Zoom's deauthorization webhook, not
  the client: `worker/user-data.test.js` stands in. Not rerun. `worker/contact.js` is
  unchanged; the capture doors save exactly as before.
- Reviewed against the settings move (`feat/zoom-origin-move`, 2026-12-15): `purgeUserData` (`worker/user-data.js`) also deletes `move:zoom:<uid>`, the copy of the user's settings kept for the move to the new address, and reports it as `moveDeleted`. The contact delete and its order are unchanged; the uninstall step gains one more key to check gone where it reads KV. `worker/user-data.test.js` stands in. Not rerun.
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. The club-join approve in `UpgradeModal.jsx` ignores the result as before, and `authorize` / `onAuthorized` are untouched, so no step moves (`UpgradeModal.clubJoin.test.jsx` mocks the new shape). [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against `feat/card-pixels` (#266, 2026-12-22): on Windows and Mac a built-in card goes to Zoom as 640x360 pixels instead of by address in Timer + Camera, with the address as the fallback; phones and tablets keep the address (`zoomSdk.js`, `sendsCardsAsPixels`). Nothing about the authorization code or its timing changes, so no step moves. Not rerun.
