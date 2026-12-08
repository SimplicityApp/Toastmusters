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
Sounds, Your own cards (from the Report tab), Timing rules and Meeting polls, reopening the sheet
each time.
Expect: the sheet has "You're on Pro through Claude Test Club." Under it, "What's in your Pro"
lists Sounds (what it is set to), Your own cards, Timing rules, Agenda read by AI, Meeting polls
and Settings that follow you. Below that come "Take the Pro tour" and "See everything in Pro",
then "Your club: Claude Test Club" with its three ticks, then a line that the club pays. Each Open
closes the sheet and opens the Sounds sheet, the Cards sheet (the panel goes to the Timer tab),
Roles & timing rules, or the Poll tab.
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
Expect: Zoom opens the system browser at toastmusters.com/pro. The address is the apex, which
Zoom's allow list names, and the site sends it on to www.toastmusters.com/pro. The sheet shows no
"Could not open the browser" line. (Until this ships to production, the page there is a 404. What
is checked is that Zoom lets the link out.)
Evidence: screenshot of the browser's address; PostHog `pro_page_opened`.

### PH-05 · auto · Billing only for a subscription, and a code field for Pro with no club
Do: on a device that is Pro with no club (a grant or a subscription), press Pro. Then, from ⋯,
"Join my club with a code".
Expect: a grant shows "Nothing to pay: this Pro was given to your account." and no Manage
billing; a subscription shows Manage billing. Either way "Join your club with a code" has the code
field and Activate. The club device of PH-01 shows neither.
Evidence: screenshots.

### PH-06 · auto · The page on the web
Do: open https://www.timer-dev.simple-tech.app/pro in a browser.
Expect: "Toastmasters Timer Pro" with its seven parts, each with its screenshot from
/zoom/pro/. The page head has `<meta name="robots" content="noindex">` until Pro launches. The
footer is the site's. /pro/<CODE> still opens the club join page.
Evidence: screenshot; the page source's robots meta.

## Not covered
- Added 2026-12-08 (`feat/pro-help`). PH-01 to PH-03, PH-05 and PH-06 are panel or website UI
  only, and `e2e/zoom.pro-help.spec.js` stands in for them in Chromium and WebKit. That covers the
  Pro sheet's list, each Open in both looks, the tour's steps, start-once, and the Timer-tab rule.
  PH-04 opens a link, so it is on the Zoom-only surface and owes a run in the real client. It
  goes through the same `openExternalUrl` and apex rewrite that [new-look](new-look.md) NL-11 and
  NL-23 prove for the tutorials and Buy me a coffee links.
- Checkout's "Thank you" with Take the Pro tour (a real purchase) is not stepped. The Pro tour
  waits while any sheet or dialog is open, which is unit-tested.
