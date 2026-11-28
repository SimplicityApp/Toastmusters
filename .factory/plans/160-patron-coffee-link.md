# Monetization: add a "Buy Me a Coffee" patron option alongside Pro (#160)

## Problem
Pro is the only way to pay for Toastmusters today. People who like the free timer and want to
say thanks, without needing Pro's features, have no way to do it. The issue asks for a low-key
"Buy Me a Coffee" patron link that sits beside Pro, never replaces it and never locks anything.

Plan review (2026-11-28) widened it: the link also goes in the Zoom app, in both looks, in one
footer that is always visible. Feedback and Review merge into one item to make room, so "Buy me
a coffee" and "Upgrade to Pro" can show their full text.

## Findings
Nothing donation-related exists yet. A search for coffee, ko-fi, donat, sponsor, patron and tip
only finds "Coffee break" agenda fixtures and the "not sponsored by Toastmasters International"
disclaimer.

**External link constants.** These belong in `packages/shared/appLinks.js`. Its header (:1-3)
says it holds "external links that more than one component needs". Two examples:
`ZOOM_MARKETPLACE_REVIEW_URL` (:9) and `TUTORIALS_URL` (:32). The file is re-exported from
`packages/shared/index.js:9`.

**Landing page footer** (`apps/web/src/pages/Landing.jsx:985-1037`):
- It has four columns: Resources, Legal, Get Started and Tools. Under them is the copyright line (:1036).
- External links use `target="_blank" rel="noopener noreferrer"` with `onClick={trackCta(cta, 'footer')}` (e.g. :1016). `trackCta` is at :605 and sends `cta_clicked`.

**Web timer footer** (`apps/web/src/components/Footer.jsx:40-70`, mounted at
`apps/web/src/pages/TimerApp.jsx:119`):
- It holds three icon links: Add to Zoom, Send Us Feedback and Leave a Review.
- Each external link already uses `target="_blank" rel="noopener noreferrer"` and `trackEvent('cta_clicked', { …, location: 'timer-footer' })` (:47).
- At the panel's 480 px width its labels already wrap to two lines; a fourth item does not make it taller (measured 2026-11-28).

**Static pages.** All 13 pages in `apps/web/public/*.html` (the 11 SEO pages, `404.html` and
`tutorials.html`) hand-copy one `<footer>` with 16-20 links. `/support` is
`apps/zoom-app/public/support.html` (rewritten in `worker/index.js:36-41`). It has no footer, and
it is the support URL on the Marketplace listing, so Zoom reviewers see it.

**Zoom app, classic footer** (`apps/zoom-app/src/components/Footer.jsx:84-133`): Send Us
Feedback, Review, then the Pro slot (Upgrade / Pro once released, `ProComingSoon` before). The
comment at :84 says labels must stay short in the 400 px panel. Measured in the real footer:
- "Feedback · Upgrade to Pro · Buy me a coffee" inline at today's padding needs 435 px: it does not fit 400.
- Adding a fourth item, even an icon-only cup, wraps "Send Us Feedback" onto two lines.
- Three equal columns with the icon above a 12 px label fit every full label at 360 px.

**Zoom app, new look (design B)** has no footer:
- The top row holds the section switch, the Pro chip (`b/ProChip.jsx`) and the ⋯ menu (`b/TopBar.jsx`).
- The ⋯ menu's help group holds How-to videos, Send feedback and Rate the app (`b/MoreMenu.jsx:154-166`).
- `e2e/zoom.new-look.spec.js` checks the classic look's footer is visible (:29), asserts the new look has none (:40) and lists the exact ⋯ items (:236-245).

**Zoom app: opening a link.**
- External URLs open through `openExternalUrl` (`apps/zoom-app/src/utils/zoomSdk.js:2176`), which calls `zoomSdk.openUrl`.
- `openUrl` only opens domains on the Marketplace Domain Allow List. `www.toastmusters.com` is on it (`appLinks.js:20-23`, review of 2026-10). `buymeacoffee.com` is not.
- So the Zoom app opens `https://www.toastmusters.com/coffee`, and the Worker redirects that to the Buy Me a Coffee page. No new allow-list review is needed.
- Zoom requires the listing to disclose paid features (`docs/BILLING.md:199-203`). A voluntary tip unlocks nothing, so it is not a paid feature, but a reviewer may ask about it.

**Reports.**
- None of the three Report tabs has a footer: web `ReportTab.jsx`, Zoom classic `ReportTab.jsx` and `b/ReportTabB.jsx`.
- The exported image and the hosted `/r/<token>` page end with "Timed with Toastmusters Timer" (`packages/shared/reportImage.js:38`, `worker/club-share.js:305-308`).

**Content Security Policy (CSP).** A plain `<a>` link and a Worker redirect need no CSP change.
The official BMC floating widget would need `script-src` and `frame-src` changes to `ROOT_CSP`
(`worker/index.js:25-26`), both `vercel.json` copies and `worker/csp.test.js`.

**Tests in this area.**
- Web: `Landing.test.jsx` checks footer links (:265, :276); `components/Footer.test.jsx` checks Add to Zoom (:19) and the review link (:26, :34).
- Zoom classic: `components/Footer.test.jsx` and `ProComingSoon.test.jsx`; `e2e/zoom.pro-coming-soon.spec.js:14-16, :40-43` find the Pro button inside `footer`.
- Zoom new look: `b/TopBar.test.jsx` (:91, :104 the ⋯ menu), `b/NewLookShell.test.jsx`, `e2e/zoom.new-look.spec.js`.
- Zoom-client specs whose `covers` this touches: `pro-coming-soon.md` (Footer.jsx, ProComingSoon.jsx), `pro-launch.md` (Footer.jsx), `new-look.md` (all of `apps/zoom-app/src/b`).

## Approach
One stacked footer in every Zoom panel, plain links on the web. The design is on the Claude
Design canvas "Zoom panel footer: coffee and Pro" (https://claude.ai/artifact/RaGBTy2ZkiB6J1Jp4Nsp7E),
boards "Old look · stacked footer", "New look · stacked footer" and "New look at 360 px ·
Feedback opened".

1. **Constants** in `packages/shared/appLinks.js`:
   - `PATRON_URL = 'https://buymeacoffee.com/shuhao'`: the web links use it directly.
   - `PATRON_REDIRECT_URL = 'https://www.toastmusters.com/coffee'`: the Zoom app opens this, because only the toastmusters.com domain is allow-listed.
   - Doc comments: a thank-you only, unlocks nothing.
2. **Worker** (`worker/index.js`): `GET /coffee` returns a 302 to `PATRON_URL`. It is a 302, not a 301, so browsers don't cache it and the target can change later. It sits next to the other clean-URL routes and before the static asset fallback.
3. **Zoom footer** (`apps/zoom-app/src/components/Footer.jsx`), restyled as three equal columns, left to right: Feedback, the Pro slot, Buy me a coffee. Each column is a button with an 18 px icon above a 12 px label, at least 48 px tall.
   - **Feedback** (MessageSquare) opens a small menu above it with two items:
     - "Send feedback" opens today's `FeedbackModal` and keeps `feedback_button_clicked`.
     - "Rate the app" runs today's `handleReviewClick`: `review_prompt_accepted` with `source: 'footer'`, and `markPromptAnswered(REVIEW_PROMPT)` only once the listing opened.
     - The menu closes on Escape, on an outside click and after a choice.
   - **The Pro slot**, in the middle, keeps today's logic:
     - Pro not released: `ProComingSoon`, restyled to the column, lock icon, label "Pro coming soon".
     - Released, free plan: "Upgrade to Pro" (Sparkles, blue).
     - Pro plan: "Pro" (amber).
     - The red "New" dot and the preloaded Upgrade dialog stay as they are.
   - **Buy me a coffee** (Coffee), on the right, calls `openExternalUrl(PATRON_REDIRECT_URL)` and sends `cta_clicked` `{ cta: 'patron', location: 'zoom-footer', look: 'classic' | 'new' }`. If the open fails, a toast says to visit buymeacoffee.com/shuhao.
4. **New look** gets the same `Footer` at the bottom of `b/NewLookShell.jsx`, with `look="new"`:
   - `b/TopBar.jsx` drops the Pro chip, since the footer's Pro slot replaces it. `b/ProChip.jsx` is removed if nothing else uses it.
   - `b/MoreMenu.jsx` drops "Send feedback" and "Rate the app". It keeps How-to videos, Your plan, Join my club with a code, Roles & timing rules and Clear the timer from my video.
5. **Landing footer**, Get Started column (`Landing.jsx:1014-1019`): add "Buy me a coffee".
   - `href={PATRON_URL}`, `target="_blank"`, `rel="noopener noreferrer"`, `onClick={trackCta('patron', 'footer')}`.
   - Same classes as its neighbours, with no button styling.
6. **Web timer footer** (`apps/web/src/components/Footer.jsx`): add a fourth link after "Leave a Review".
   - Lucide `Coffee` icon and the text "Buy me a coffee", with the same classes and `rel` as its neighbours.
   - `trackEvent('cta_clicked', { cta: 'patron', location: 'timer-footer', page: '/timer/app' })`.
7. **Static pages**: add the same "Buy me a coffee" link (`PATRON_URL`, new tab, `rel="noopener noreferrer"`) to the footer of each of the 13 pages in `apps/web/public/*.html`, and as one line on `apps/zoom-app/public/support.html`.
8. No flag, no billing or entitlement change, no CSP change. Nothing is gated.

Rejected:
- **Four inline footer buttons:** they don't fit 400 px; "Send Us Feedback" wraps (measured).
- **Inline footer with an icon-only Feedback:** 364 px, so it fits 400 but not a 360 px panel.
- **Coffee only in the new look's ⋯ menu:** it hides the link behind a click. Owner's call: everything visible in a footer in both looks.
- **Opening buymeacoffee.com straight from Zoom:** it needs a new allow-list review. The toastmusters.com redirect avoids that.
- **BMC floating widget:** third-party script and frame exceptions in three CSP copies, and a bubble on every page.
- **Report tab, exported image or share page:** reports go to whole clubs, so an ask there reads as a nag.
- **Recurring tiers or patron perks:** any perk turns the link into a second paywall. Thanks only.
- **A feature flag:** a static link has nothing to roll back that a revert can't. Flags also touch `worker/flags.js` (riskHigh).

## Acceptance criteria
- AC-1: Given the landing page at `/`, when the footer renders, then a "Buy me a coffee" link points at `PATRON_URL` with `target="_blank"` and `rel="noopener noreferrer"`.
- AC-2: Given the landing page, when a visitor clicks "Buy me a coffee", then `cta_clicked` is sent with `{ cta: 'patron', location: 'footer', page: '/' }`.
- AC-3: Given the web timer at `/timer/app`, when the footer renders, then a "Buy me a coffee" link points at `PATRON_URL` with `target="_blank"` and `rel="noopener noreferrer"`, after "Leave a Review", and Add to Zoom, Send Us Feedback and Leave a Review are still there.
- AC-4: Given the web timer, when someone clicks "Buy me a coffee", then `cta_clicked` is sent with `{ cta: 'patron', location: 'timer-footer', page: '/timer/app' }`.
- AC-5: `PATRON_URL` is `https://buymeacoffee.com/shuhao` and `PATRON_REDIRECT_URL` is `https://www.toastmusters.com/coffee`, both exported from `@toastmaster-timer/shared`.
- AC-6 (nothing gated): Given someone who never clicked the link, then the timer, agenda and report flows in both looks and on the web behave as before.
- AC-7 (one footer, both looks):
  - Given the Zoom panel in the classic look or the new look, at 360 px and at 400 px wide, then a footer shows three equal columns, left to right: Feedback, the Pro slot, and Buy me a coffee.
  - Each label shows in full on one line, and nothing scrolls sideways.
- AC-8 (new look clean-up): Given the new look, then the top row has no Pro chip, and the ⋯ menu has no "Send feedback" or "Rate the app" but still has its other items.
- AC-9 (merged Feedback):
  - When someone presses Feedback, then a menu opens with "Send feedback" and "Rate the app".
  - "Send feedback" opens the feedback form and sends `feedback_button_clicked`.
  - "Rate the app" opens the Marketplace listing and sends `review_prompt_accepted` with `source: 'footer'`. It marks the review prompt answered only if the listing opened.
  - Escape or a click outside closes the menu.
- AC-10 (coffee in Zoom):
  - When someone presses "Buy me a coffee" in the Zoom panel, then `openExternalUrl` is called with `PATRON_REDIRECT_URL`, and `cta_clicked` is sent with `{ cta: 'patron', location: 'zoom-footer', look }`.
  - If the open fails, a toast names buymeacoffee.com/shuhao.
- AC-11 (Pro slot):
  - Given the `pro` flag off, the slot shows "Pro coming soon" with today's locked popover.
  - Given it on and a free plan, the slot shows "Upgrade to Pro", which opens the Upgrade dialog.
  - Given a Pro plan, the slot shows "Pro".
  - The "New" dot behaves as today.
- AC-12: A GET of `/coffee` on the main site returns a 302 whose `Location` is `PATRON_URL`.
- AC-13: `/support` shows a "Buy me a coffee" link to `PATRON_URL` that opens in a new tab.
- AC-14: Each of the 13 pages in `apps/web/public/*.html` has a "Buy me a coffee" link to `PATRON_URL` in its footer, with `target="_blank"` and `rel="noopener noreferrer"`.

## Test list
| AC | Unit | Playwright | Zoom-client spec |
|---|---|---|---|
| AC-1, AC-2 | `Landing.test.jsx`: new cases for the link and its `trackEvent` | NEW `e2e/web.patron-link.spec.js`: `/` footer link href, target, rel | none: `Landing.jsx` is not covered |
| AC-3, AC-4 | web `components/Footer.test.jsx`: new cases (attributes, order, event); :19, :26, :34 stay green | `e2e/web.patron-link.spec.js`: `/timer/app` footer link | none |
| AC-5 | `packages/shared/__tests__/appLinks.test.js`: both constants and their exports | — | none |
| AC-6 | existing suites unchanged | `web.timer-flow`, `web.report-flow`, `web.agenda-flow`, `zoom.new-look` flow tests stay green | — |
| AC-7 | zoom `components/Footer.test.jsx`: three items in order (Feedback, Pro slot, Buy me a coffee), full labels; `b/NewLookShell.test.jsx`: footer present | `e2e/zoom.new-look.spec.js` :40 changes from "no footer" to "footer with three items in order", at 360 and 400; the classic look's check at :29 gains the same order; no sideways scroll | `new-look.md`, `pro-coming-soon.md`: steps updated to the new footer, checked in the real client |
| AC-8 | `b/TopBar.test.jsx` :91, :104 updated (no chip, fewer items) | `zoom.new-look.spec.js` :236-245 item list updated | `new-look.md` |
| AC-9 | zoom `Footer.test.jsx`: menu opens, each item's handler and events, Escape closes | NEW case in `e2e/zoom.new-look.spec.js`: Feedback → both items visible | `new-look.md` and `pro-launch.md` step for Rate the app opening the Marketplace |
| AC-10 | zoom `Footer.test.jsx`: `openExternalUrl` called with `PATRON_REDIRECT_URL`; failure → toast | — | new step in `new-look.md`: Buy me a coffee opens the browser on the BMC page (via /coffee) |
| AC-11 | `ProComingSoon.test.jsx` and zoom `Footer.test.jsx` (three plan states) | `e2e/zoom.pro-coming-soon.spec.js` :14-16, :40-43 updated to the new labels | `pro-coming-soon.md`, `pro-launch.md` |
| AC-12 | `worker/routing.test.js`: `/coffee` → 302, `Location` = `PATRON_URL` | — | none |
| AC-13, AC-14 | NEW `apps/web/src/staticPages.patron.test.js`: reads each of the 13 html files and `support.html`, asserts the link and its attributes | — | none |

## Risk
**Medium.** The web part is low: static links and one constant. The Zoom part changes the panel
layout in both looks:
- The new look gains a footer.
- The Pro chip moves from the top row to the footer.
- Two ⋯ items move into the merged Feedback menu.

That touches the Pro entry point people use today, so the Zoom station must run `new-look.md`,
`pro-coming-soon.md` and `pro-launch.md` in the real client. No `config.json` `riskHigh` path is
touched: `worker/index.js` gets one redirect route, and billing, entitlements, flags and the CSP
are unchanged.

Watch for:
- **The redirect.** `/coffee` must be routed before the static asset fallback and must not catch the `zoom.` host's sidebar routing.
- **The listing.** A Zoom reviewer may ask about the tip link at the next review (`docs/BILLING.md:199-203`). It unlocks nothing, so the listing needs no paid-feature line, but have that answer ready.
- **Ownership.** `buymeacoffee.com/shuhao` exists and belongs to the owner (confirmed 2026-11-28).

## Open questions
Answered by the owner on 2026-11-28.
- **Q1: Platform.** Buy Me a Coffee, Ko-fi or GitHub Sponsors?
  **Answer: Buy Me a Coffee.**
- **Q2: The account and handle.** Which BMC page does `PATRON_URL` point at?
  **Answer: `https://buymeacoffee.com/shuhao`.** The page exists and is the owner's.
- **Q3: One-time or recurring, and perks?**
  **Answer: set on the Buy Me a Coffee page itself, not in our code.** We only link to the page; no perks in the app.
- **Q4: The Zoom app.**
  **Answer: yes, in both looks, always visible.** One stacked footer, left to right: Feedback (Send feedback and Rate the app merged), the Pro slot, and Buy me a coffee, all with full labels. The new look's Pro chip and its ⋯ Send feedback and Rate the app move into it. Design: Claude Design canvas "Zoom panel footer: coffee and Pro". The Zoom app reaches the page through the allow-listed `www.toastmusters.com/coffee` redirect.
- **Q5: Placement on the web.**
  **Answer: everywhere.** The landing footer, the web timer footer, `/support` and the 13 static pages.
- **Q6: Wording.**
  **Answer: "Buy me a coffee"**, with no extra note.
- **Q7: Acceptance criteria.**
  **Answer: rewritten above (AC-1 to AC-14) from these answers.** Confirm, or edit them before adding `plan:approved`.
