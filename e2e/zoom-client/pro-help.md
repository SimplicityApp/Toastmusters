---
id: pro-help
title: Pro, explained (the Pro sheet's features, the Pro tour, the /pro page)
status: stale
covers:
  - apps/zoom-app/src/components/ProFeatures.jsx
  - apps/zoom-app/src/utils/panelRequests.js
  - apps/zoom-app/src/hooks/useProTourAutoStart.js
  - apps/web/public/pro.html
automated:
  - e2e/zoom.pro-help.spec.js
  - apps/zoom-app/src/components/UpgradeModal.pro.test.jsx
  - apps/zoom-app/src/hooks/useProTourAutoStart.test.jsx
  - apps/zoom-app/src/utils/panelRequests.test.jsx
  - apps/zoom-app/src/components/GuideTour.test.jsx
  - worker/routing.test.js
  - e2e/web.promotion.spec.js
  - worker/promotion.test.js
needs:
  - dev deployed
  - FLAGS_FORCE "1" (`pro`, `sounds`, `polls`, `agenda_ai` and `new_look` on); for PH-02 "1,new_look=0"
  - the test device on its club's Pro (Claude Test Club); a Pro device with no club for PH-05's first half
  - for PH-03, `toastmaster_pro_tour_started` removed and the app opened on the Timer tab
verified_at: never
verified_on: never
---

# Pro, explained

## Purpose
Someone on Pro opened the Pro sheet and saw "You are on Pro" and Manage billing. They could not
tell what Pro gave them or where it was (owner, 2026-12-08). This spec catches four failures. The
Pro sheet doesn't list what is in Pro. An Open button doesn't land on its feature in either look.
The Pro tour doesn't start once by itself, starts twice, or pulls someone off another tab. And
"See everything in Pro" doesn't reach the web page through Zoom's Domain Allow List.

## Steps

### PH-01 · auto · The Pro sheet lists what is in Pro, and each Open lands on it (design B)
Do: with FLAGS_FORCE "1" and the device on design B, press the footer's Pro. Then press Open on
Sounds, Your own cards from the Report tab, and Meeting polls, reopening the sheet each time.
Expect: the sheet has "You're on Pro through Claude Test Club." Under it, "What's in your Pro"
lists, in order: Your club (shared timing presets, branding on cards and reports, the meeting
archive; no Open), Sounds (what it is set to), Your own cards, Agenda read by AI, Meeting polls,
and Follows you to every computer (timing rules, settings and card pictures; no Open). There is
no Timing rules row. Below that come "Take the Pro tour" and "See everything in Pro", then a line
that the club pays. Each Open closes the sheet and opens the Sounds sheet, the Cards sheet (from
Report, the panel goes to the Timer tab first) or the Poll tab. On a Pro device with no club, the first row is "Pro
for your club" (up to 3 more people), with "Join your club with a code" below.
Evidence: screenshots; PostHog `pro_feature_opened` (`part`).

### PH-02 · auto · The same on today's panel
Do: with FLAGS_FORCE "1,new_look=0", go to AGENDA, press Pro, then Open on Your own cards. Close
it, press Pro again, and Take the Pro tour; Next through every step.
Expect: the panel goes to LIVE and the Card Images dialog opens. The tour rings the Sounds button,
the card images button, AGENDA, POLL and the footer's Pro button, "1 of 5" to "5 of 5", with the
card beside each ring.
Evidence: screenshots; PostHog `guide_opened` (`tour: "pro"`, `source: "pro_sheet"`).

### PH-03 · auto · The Pro tour starts once by itself, only on the Timer tab
Do: remove `toastmaster_pro_tour_started` and Refresh app. Switch to Agenda at once and wait
5 s. Go back to the Timer tab. Next through the tour. Refresh app and wait 10 s.
Expect: no tour while Agenda is open. About 2 s after the Timer tab is back, the Pro tour starts:
Sounds, Your own cards, Timing rules and your club (⋯), Agenda read for you, Run the vote, then
Your Pro on the footer button. After the refresh, no tour.
Evidence: screenshots; PostHog `guide_opened` (`tour: "pro"`, `source: "auto"`);
`toastmaster_pro_tour_started` set.

### PH-04 · auto · "See everything in Pro" opens the page in the browser
Do: press Pro, then "See everything in Pro".
Expect: Zoom opens the system browser on the Pro page, signed in: since 2026-12-20 the link is the
one-time hand-off (`/api/auth/handoff?t=…&to=%2Fpro`, worker/auth-handoff.js), on the apex in
production, which Zoom's allow list names; the Worker moves it to www, spends it and lands on
www.toastmusters.com/pro ([web-handoff](web-handoff.md) WH-03 and WH-04 check the signed-in half).
Without a hand-off (no session, or a failed request) it opens toastmusters.com/pro as before, and
the site sends it on to www. The sheet shows no "Could not open the browser" line.
Evidence: screenshot of the browser's address; PostHog `pro_page_opened` (with `signed_in`).

### PH-05 · auto · Billing only for a subscription, and a code field for Pro with no club
Do: on a device that is Pro with no club (a grant or a subscription), press Pro. Then, from ⋯,
"Join my club with a code".
Expect: a grant shows "Nothing to pay: this Pro was given to your account." and no Manage
billing; a subscription shows Manage billing. Either way "Join your club with a code" has the code
field and Activate. The club device of PH-01 shows neither.
Evidence: screenshots.

### PH-06 · auto · The page on the web
Do: open https://www.timer-dev.simple-tech.app/pro in a browser.
Expect: "Toastmusters Timer Pro" with its seven parts, each with its screenshot from
/zoom/pro/. The page head has no `robots` meta, and its canonical link is
https://www.toastmusters.com/pro. The footer is the site's, with Timer Pro in it. /pro/<CODE> still opens the club join page. With `pro` on for the visitor
(FLAGS_FORCE "1" on dev), "How to get Pro" shows under the opening paragraph: Upgrade to Pro in
Zoom, or the account page on the website. While the launch offer in
`packages/shared/promotion.js` is live (2026-12-20 to 2027-02-28), an offer box with its lead,
text and terms sits at the top of that section; before 2026-12-20 there is no offer box. With
`pro` off the section is not there.
Evidence: screenshot; the page source (no robots meta, the canonical link); the `GET /api/promotion` answer in the
browser's network tab (`{ pro, promotion }`).


Run 2026-12-16, Mac only (dev 5e028e6 with the debug panel, Zoom for Mac; log: test-runs/2026-12-16-pro-release-check-mac/run.md; machine B steps deferred to the PC run): PH-01 (design B), PH-02 (today's panel: Open on Your own cards → LIVE and Card Images; the Pro tour's five rings) and PH-04 (Zoom let the link out; toastmusters.com/pro 301s to www, now live in production) passed. PH-05's club half: this club admin also has its own test-mode subscription, so the sheet shows Manage billing (`entitlement.source === 'subscription'`), which is right; the step's 'shows neither' assumes a club-only device. PH-05's no-club half not run (the account owns its club). PH-03 not run (needs the webview inspector to remove `toastmaster_pro_tour_started`). PH-06 not run.

## Not covered
- Reviewed against the Open buttons while a tab is loading (#373, 2027-01-01): in
  `utils/panelRequests.js` the shell now hears a request before the Timer tab can take it, and a
  tab stops listening as soon as it is off screen. So Open on Your own cards and Sounds also works
  while Report, Agenda or Poll is still loading in design B, as its code arrives, and on today's
  panel after a switch to the new look and back. PH-01 and PH-02 read the same: their steps and
  expected results don't change. Panel state only, not the Zoom-only surface:
  `e2e/zoom.pro-help.spec.js` (`design B: "Open Your own cards" opens its sheet while the Report tab
  is still loading` and its five siblings; `today's panel, back from the new look: Open works while
  the REPORT tab is still loading`) and `panelRequests.test.jsx` stand in, in Chromium and WebKit.
  Not rerun in Zoom.
- Reviewed (`seo/pro-page-in-search`, 2026-12-24): `pro.html` loses its `noindex` now that Pro is
  out, and gains New Look Guide and Timer Pro in its footer. PH-06's Expect and Evidence are
  updated. Website only, not the Zoom-only surface: `apps/web/src/proPage.test.js` stands in.
  PH-04's link is unchanged.
- Reviewed against the sign-in hand-off (`feat/zoom-web-handoff`, 2026-12-20): "See everything in
  Pro" now asks `POST /api/auth/handoff` for a one-time signed-in link to `/pro` and opens that,
  or the plain page when there is none. PH-04's Expect is reworded; its run is
  [web-handoff](web-handoff.md) WH-03, and `e2e/zoom.web-handoff.spec.js` ("See everything in Pro
  opens the Pro page signed in") stands in with the SDK mocked. Not rerun here.
- Reviewed against the Pro launch promotion (`feat/pro-launch-promotion`, 2026-12-16):
  `pro.html` gains "How to get Pro" (and the launch offer inside it), hidden until
  `public/pro-offer.js` hears from `GET /api/promotion` (`worker/promotion.js`) that `pro` is on;
  the offer box also needs a live promotion. A self-hosted script, as the static pages' CSP
  allows. PH-06's Expect and Evidence are updated. Website only, not the Zoom-only surface:
  `e2e/web.promotion.spec.js` ("the static Pro page" › its four cases) and
  `worker/promotion.test.js` stand in. PH-04's link is unchanged.
- Added 2026-12-08 (`feat/pro-help`). PH-01 to PH-03, PH-05 and PH-06 are panel or website UI
  only, and `e2e/zoom.pro-help.spec.js` stands in for them in Chromium and WebKit. That covers the
  Pro sheet's list, each Open in both looks, the tour's steps, start-once, and the Timer-tab rule.
  PH-04 opens a link, so it is on the Zoom-only surface and owes a run in the real client. It
  goes through the same `openExternalUrl` and apex rewrite that [new-look](new-look.md) NL-11 and
  NL-23 prove for the tutorials and Buy me a coffee links.
- Reviewed (`feat/polls-locked`, 2026-12-09): "What's in your Pro" now lists only what Pro adds. The club comes first ("Your club" with what it shares, or "Pro for your club": up to 3 more people), then Sounds, Agenda read by AI and Meeting polls, then one "Follows you to every computer" row (own cards, timing rules and settings) while signed in. The Your own cards and Timing rules rows and their Open buttons are gone: both are free on one computer. The club's three ticks under "Your club: <club>" are gone from the sheet; the club row says them. Panel UI only, not the Zoom-only surface: `e2e/zoom.pro-help.spec.js` and `UpgradeModal.pro.test.jsx` stand in. PH-01 and PH-02 now press Open on Sounds where they pressed Your own cards and
  Timing rules (`design B: the Pro sheet says what is in Pro…` and `today's panel: Open goes to the
  LIVE tab's dialogs…` stand in). The Pro tour (PH-03) still visits Your own cards and Timing rules; it is unchanged.
- Reviewed (`feat/pro-list-club`, 2026-12-09), custom card sets made Pro: "Your own cards" is back in the list as
  a Pro row with an Open (the Cards sheet, or Card Images on today's panel), and the "Follows you"
  row narrows to timing rules, settings and card pictures. PH-01 and PH-02 open it again. Panel UI
  only: `e2e/zoom.pro-help.spec.js` ("design B: the Pro sheet says what is in Pro…", "today's
  panel: Open goes to the LIVE tab's dialogs…") and `UpgradeModal.pro.test.jsx` stand in.
- Reviewed (`seo/toastmusters-trust`, 2026-12-11): `pro.html` names the product "Toastmusters
  Timer Pro" in its title, H1 and descriptions, and its footer gains an About link. Website copy
  only, not the Zoom-only surface: PH-06's expected heading is updated; `staticPages.test.js`
  ("links to About in its footer") stands in for the footer.
- Checkout's "Thank you" with Take the Pro tour (a real purchase) is not stepped. The Pro tour
  waits while any sheet or dialog is open, which is unit-tested.
