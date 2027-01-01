---
id: zoom-deeplink
title: "Open in Zoom" deeplink launches the right app
status: current
covers:
  - packages/shared/appLinks.js
  - apps/web/src/pages/Landing.jsx
  - apps/web/src/pages/Reconnect.jsx
  - apps/web/src/pages/OAuthRedirect.jsx
  - apps/web/src/pages/BillingSuccess.jsx
automated:
  - packages/shared/__tests__/appLinks.test.js
  - apps/web/src/pages/Landing.test.jsx
  - apps/web/src/pages/OAuthRedirect.test.jsx
needs:
  - dev deployed (VITE_ZOOM_OAUTH_REDIRECT is set by `npm run cf:deploy:dev`)
  - in a meeting, dev app closed in the panel before DL-02
verified_at: d9df4e7
verified_on: 2026-12-17
---

# "Open in Zoom" deeplink launches the right app

`zoomAppDeeplink()` builds `https://marketplace.zoom.us/zoomapp/<id>/context/meeting/target/launch/deeplink`
from the `client_id` of the build's install URL, on the assumption that a Zoom app's id is its
OAuth client id. Unit tests prove the string; only Zoom can say the link launches an app.

## Purpose
Catches a link that is well formed but that Zoom's Marketplace does not resolve, or that opens
the wrong app (production from a dev page, or the reverse).

## Steps

### DL-01 · auto · Page carries this build's client id
Do: open the dev landing page and read every "Add to Zoom" href (page JS), including the one
inside the "Watch the demo" dialog, and, while a scope-update campaign runs (#246), "Add it
to Zoom again" in the note beside the hero's "Add to Zoom". Then follow "Reconnect it" to `/reconnect?source=homepage_link` and
read "Approve in Zoom" and "Already approved? Open in Zoom". Since #96 the landing page links to
`/reconnect` instead of carrying the deeplink itself.
Expect: all use the dev client id (`kgpoX2A6TY2BvdctzK9iw`); no `DsFHK5sNQs2_VFyeQky2sg`.
Evidence: the hrefs.
Reviewed 2026-11-02 against the Timer role section's new in-body guide links: no Zoom link
changed, so no step changes.
Reviewed 2026-11-02 against #94: `appLinks.js` gains `ZOOM_MANAGE_APPS_URL` and
`ZOOM_SIGNIN_PERMISSION_HELP_URL` for the web sign-in failure actions; `zoomAppDeeplink()` is
unchanged, so no step changes.
Reviewed 2026-11-24 against the reconnect page's new ways home (header logo, header
**Homepage**, all to `/?home`): "Approve in Zoom" and "Open in Zoom" are unchanged, so no step
changes.
Reviewed 2026-12-22 against #295 (the club globe replaces the "Trusted by" strip on the landing
page): the section has no Zoom link and calls nothing in Zoom, so no step changes and no real run
is needed. `Landing.test.jsx` still checks every "Add to Zoom" href; `e2e/web.club-globe.spec.js`
covers the section.
Reviewed 2026-12-23 (`feat/homepage-clubs-and-reconnect`): the campaign's banner becomes a note beside
the hero's "Add to Zoom" with the same install URL, so this step reads "Click here" instead of the
banner's "Approve in Zoom". No deeplink changes, so no real run. `Landing.test.jsx` (the note goes
where the button goes) and `e2e/web.reconnect.spec.js` stand in. The globe also names more clubs
and adds their areas; it has no Zoom link.
Reviewed 2026-12-23 (`fix/reconnect-note-copy`): that note's link now reads "Add it to Zoom again", so
this step does too. Its install URL is unchanged, so no real run. The same tests stand in.
Last run (2026-11-25, dev 3955a0a, PR #176): PASS. Landing: four "Add to Zoom" hrefs and the one in the
demo dialog all carry `kgpoX2A6TY2BvdctzK9iw`; `/reconnect`'s "Approve in Zoom" and "Already
approved? Open in Zoom" too; the production id appears nowhere on either page.
Run 2026-11-28 (factory/160 c5fe7f9, dev 623ff0a2, PR #179): PASS. Landing: four "Add to Zoom" hrefs
and the demo dialog's carry `kgpoX2A6TY2BvdctzK9iw`; `/reconnect`'s two links too; the production id
appears on neither page. The landing footer's new "Buy me a coffee" is a plain link to
buymeacoffee.com/shuhao, not a deeplink. Log: test-runs/2026-11-28-160-patron-coffee-link/run.md.

### DL-02 · auto · Zoom resolves the link
Do: `curl -s -o /dev/null -w '%{http_code} %{redirect_url}' <deeplink>` for the page's link,
and for the production link as a control. Then close the app in the meeting panel (⋯ → Close
current app), open the link, and look at the result.
Expect: production: a 302 to `zoom.us/launch/zoomapp/<token>` and the Zoom client opens the
app; a 200 "Oops, The application is not found" is a failure. Dev: a 200 "not found" is
expected, because the dev app has no Marketplace app page, so its deeplink never resolves; only
DL-01 (the dev id is in the link) can pass there.
Evidence: curl output for both ids; screenshot of the panel.
Last run (2026-10-13): production 302, dev 200 "not found" (expected on dev, see above).
Dev result reconfirmed 2026-11-01.
2026-11-28 (c5fe7f9): curl again: production 302 to `zoom.us/launch/zoomapp/…`, dev 200 "not found".
The in-Zoom launch of the production link was not repeated (it would open the production app).

### DL-03 · auto · Production link unchanged
Do: with `VITE_ZOOM_OAUTH_REDIRECT` unset, or the production client id, read the link.
Expect: exactly the link used before the change (`.../zoomapp/DsFHK5sNQs2_VFyeQky2sg/...`).
Evidence: `appLinks.test.js`; curl 302.
2026-11-28 (c5fe7f9): production's `/reconnect` still links
`marketplace.zoom.us/zoomapp/DsFHK5sNQs2_VFyeQky2sg/…/deeplink`; `appLinks.test.js` green.
2026-12-17 on d9df4e7 (test-runs/2026-12-17-release-check-268): DL-01 passes. The landing page has four "Add to Zoom" hrefs and one in the demo dialog, and /reconnect has two links, all with kgpoX2A6TY2BvdctzK9iw; the production id is on neither page. DL-02 (curl: dev 200 "not found", production 302) and DL-03 pass.

## Not covered
- Reviewed (`claude/friendly-newton-93e228`, 2026-12-27): `Landing.jsx`'s footer gains a link to Speaker
  Passport (passport.toastmusters.com), and `appLinks.js` gains `PASSPORT_URL`, its entry in `TOOLS`
  and `toolHref`. Plain web links; `zoomAppDeeplink()` and the install links are unchanged, so no step
  moves and no real run. `appLinks.test.js` ("toolHref"), `Landing.test.jsx` ("links to Speaker
  Passport as a visit from the timer") and `e2e/web.passport-link.spec.js` stand in.
- Reviewed against the Home URL cutover (`chore/zoom-home-url-cutover`, 2026-12-12, #81):
  `ZOOM_OAUTH_REDIRECT_URL` becomes `https://www.toastmusters.com/oauth/redirect`, so
  `ZOOM_INSTALL_URL` installs through the new host, and the two support help links move to
  `www.toastmusters.com/support`. `zoomAppDeeplink()` reads only the client id, so every deeplink,
  DL-03's production link included, is unchanged. No step moves; `appLinks.test.js` and
  `worker/production-hosts.test.js` stand in.
- Reviewed for #246 (2026-12-15): `Landing.jsx` gains the scope-update reconnect banner, dark
  until a campaign runs, whose "Approve in Zoom" uses the same build-time install URL as "Add to
  Zoom" (DL-01 now reads it during a campaign), and "Reconnect it" adds `?source=homepage_link`.
  `Reconnect.jsx` only adds `source` to its click events; its two links are unchanged. No deeplink
  changes, so no real run. `ReconnectBanner.test.jsx`, `Landing.test.jsx`, `Reconnect.test.jsx`
  and `e2e/web.reconnect.spec.js` stand in.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): `appLinks.js` gains `PRO_URL` (www.toastmusters.com/pro, opened on the apex like the other site links). No deep link changes; no step moves.
- Reviewed (`seo/toastmusters-trust`, 2026-12-11): `Landing.jsx` renames the H1 and hero copy to
  "Toastmusters Timer", adds a hero line "An independent app, not affiliated with Toastmasters
  International" linking to /about, and an About link in the footer. Plain web links; no deeplink
  changes and no step moves. `Landing.test.jsx` and `e2e/web.reconnect.spec.js` stand in.
- Reviewed (`seo/pro-page-in-search`, 2026-12-24): `Landing.jsx` gains a footer link to `/pro`. A
  plain web link; no deeplink changes and no step moves. `apps/web/src/proPage.test.js` stands in.
- Reviewed (`feat/new-look-guide`, 2026-12-17): `Landing.jsx` gains four FAQ entries (own
  background between speeches, going back to the old look, Zoom's Allow prompt, approving the app
  again), a link under the FAQ to the new `/new-look` guide, and that guide in the footer. Plain
  web links and text; no deeplink changes and no step moves. `apps/web/src/newLookPage.test.js`
  (the FAQ in `Landing.jsx`, the JSON-LD and the static fallback agree) and `Landing.test.jsx`
  stand in.
- The hero demo video, the "Watch the demo" dialog's playback and the `#tutorials` videos;
  they are website-only and covered by `DemoDialog.test.jsx` and `Landing.test.jsx`.
- The "Open in Zoom" / "Open Zoom app" buttons on `/oauth/redirect` and `/billing/success` (they need a real
  install and a Stripe return); they share `zoomAppDeeplink()` with the landing page.
- Where Zoom shows its "Open Zoom?" browser prompt, which depends on the browser.
- `TUTORIALS_URL` in `packages/shared/appLinks.js` (added for design B's ⋯ menu, plan 13) is a
  plain web link, not a deeplink; `new-look` NL-11 opens it.
- The landing page's tutorial text. Reviewed against #168 (8a8ac2d): `Landing.jsx` changed only
  the "Name the speaker" step's copy; no deeplink step reads it. Reviewed again against d134ad0
  (2026-12-01): only the copy of the "Load your agenda" step and of the "Quick import" card
  changed (what the agenda import does with roles); no deeplink step reads either.
- The "Buy me a coffee" patron link (#160): reviewed against its implementation. `Landing.jsx`
  gains one footer link to buymeacoffee.com, and `appLinks.js` gains `PATRON_URL` and
  `PATRON_REDIRECT_URL`, plain web links rather than deeplinks; no step here reads them. The Zoom
  app's coffee button is `new-look` NL-23.
- `zoomOpenableUrl` (2026-12-07) in `appLinks.js`: moves a www.toastmusters.com link to the
  allow-listed apex before `zoomSdk.openUrl`. Reviewed: no deeplink step reads it, and it leaves
  marketplace.zoom.us links alone. [new-look](new-look.md) NL-11 and NL-23 cover it.
- Reviewed against c0689b1 (#353, 2026-12-30): the "Open in Zoom" link on `/oauth/redirect` gains
  the `rel="noopener noreferrer"` the other deeplinks already have. Its address is the same; no
  step moves. `OAuthRedirect.test.jsx` stands in.
