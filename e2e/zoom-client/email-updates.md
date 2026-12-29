---
id: email-updates
title: The "Email me about new features" switch (#296)
status: draft
covers:
  - apps/zoom-app/src/components/EmailUpdatesSwitch.jsx
  - apps/zoom-app/src/components/EmailUpdatesModal.jsx
  - apps/zoom-app/src/hooks/useEmailUpdates.js
  - apps/zoom-app/src/utils/emailUpdates.js
  - packages/shared/emailUpdates.js
  - worker/email-updates.js
automated:
  - apps/zoom-app/src/components/EmailUpdatesSwitch.test.jsx
  - worker/email-updates.test.js
  - worker/session.test.js
  - scripts/lib/announce.test.js
  - e2e/zoom.email-updates.spec.js
needs:
  - dev deployed with the ANNOUNCE_POSTAL_ADDRESS secret set (a test address; delete it after the run,
    dev is what Zoom's reviewers use)
  - an account whose contact is stored on dev (`contact:zoom:<uid>`, see [contact-capture](contact-capture.md))
  - wrangler access to the PROFILES KV namespace (dev)
verified_at: never
verified_on: never
---

# The "Email me about new features" switch (#296)

The footer's Feedback menu holds a switch, on until the user turns it off (since 2026-12-29), and
"Learn more" with the full words. Announcement email goes only to people with a yes on record, which
a contact gets by default (`docs/EMAIL_ANNOUNCEMENTS.md`, "Consent"). The Worker decides who is
offered it: `emailUpdates` on `POST /api/zoom/session` is `{ status, postalAddress }` with status
`on` or `off`, or null where there is nothing to offer. The answer goes to `POST /api/zoom/email-updates` and lands in `optin:zoom:<uid>`
(on) or `optout:zoom:<uid>` (off).

To start over, delete both keys: the next open stores the default yes again.

## Purpose
Catches a default yes that is missing or overwrites an opt-out, an answer that is lost while the
switch says otherwise, and an "off" that a later campaign would ignore.

## Steps

### EU-01 · auto · No pop-up, no dot; the default yes is stored
Do: open the dev app as an account with a stored contact and no `optin:` or `optout:` key. Open
Feedback. Read `optin:zoom:<uid>`.
Expect: no window appears and no dot sits on the Feedback icon, after any number of speeches. The
key now holds `wording: 2026-12-default`, `default: true` and a date.
Evidence: screenshot of the footer; KV value.

### EU-02 · auto · On by default; turning it off and on again
Do: in the Feedback menu, look at **Email me about new features**, then press it twice. Read
`optin:zoom:<uid>` and `optout:zoom:<uid>` after each press.
Expect: it is on, with "On unless you turn it off." and **Learn more** under it. The first press
turns it off, the menu stays open and a toast says "OK, we won't email you about the app." The
opt-out key exists. The second turns it on, a toast says "Thank you! We'll email you when there's
something new.", the opt-out key is gone and `optin:` holds `wording: 2026-12-default` and no
address. After a reload the answer is the same.
Evidence: KV values; `reqs.sh` shows `POST /api/zoom/email-updates` 200; PostHog
`email_updates_answered` with `answer: no`, then `yes`, `source: switch`.

### EU-03 · auto · Off stays off
Do: with the switch off, reload the app and reopen Feedback.
Expect: it is still off, and `optin:` is not written again. Nothing turns it back on but the person.
Evidence: KV values; screenshot of the switch.

### EU-04 · auto · Learn more
Do: with the switch on, Feedback → **Learn more**. Press **Keep them**. Open it again and press
**Stop the emails**.
Expect: a window on today's panel, a sheet on the new look, titled "Emails about new features are
on", with what the emails are for, how to stop, the mailing address and hello@toastmusters.com.
Keep them closes it and changes no key. Stop the emails turns the switch off. From off, the same
window offers **No thanks** and **Yes, email me**.
Evidence: screenshot of the window; KV value.

### EU-05 · auto · Nothing without a mailing address
Do: delete the ANNOUNCE_POSTAL_ADDRESS secret on dev and reopen the app.
Expect: for an account with no contact, the session answers `emailUpdates: null` and the menu has
only Send feedback and Rate the app. An account with a contact still sees the switch (on) and can
turn it off; one that is off is offered nothing until the address is back.
Evidence: `reqs.sh` session response; screenshot of the menu.

## Not covered
- Changed 2026-12-29 (default on, no dot): the switch, the window and the Worker answer are
  Playwright-covered; the change reaches no Zoom-only surface (no SDK call, link, other host, or
  load/sign-in). `verified_at` and `status` are untouched: the release check reruns this spec.
  `e2e/zoom.email-updates.spec.js` stands in for EU-01 ("on by default with a stored yes"), EU-02 and
  EU-03 (same test, and "someone who turned it off…"), EU-04 ("Learn more says it in full…") and
  EU-05 ("nothing is offered while…", "someone who turned it on can turn it off…"). The older notes
  below describe the earlier switch that started off.
- Part run in Zoom, 2026-12-23, the release check for #303: dev 66a954e, Zoom for Mac 7.3.0 (93366), today's
  panel. EU-02, EU-03 and EU-04 passed as written, with the KV keys, the 200s and
  `email_updates_answered` (`switch`, then `learn_more`) as expected. EU-01 in part: a
  red dot and no window on the Mac and on Windows, and on the Mac opening the menu cleared it for
  good, reload included. The Mac account had timed more than
  three speeches before, so the dot arriving after the third was not seen. EU-05 was not run: it
  deletes a secret on dev. So the spec stays `draft`. After an off and a new yes, the `optin:` key is
  the new one; after a yes and an off both keys exist, and `scripts/lib/announce.mjs` skips anyone
  with an `optout:` key.
- For EU-05 and the rest of EU-01, Playwright stands in. The change (2026-12-22, `feat/296-email-opt-in`) is a menu row, a window in the
  panel and a request to the app's own host, with nothing on the Zoom-only surface (no SDK call, no
  link opened, no other host, no change to how the app loads or signs in).
  `e2e/zoom.email-updates.spec.js` stands in for every step, in Chromium and WebKit, against the
  Worker's own code: "nothing pops up after speeches…" (EU-01), "off until pressed…" in both looks
  (EU-02, EU-03), "Learn more says it in full…" in both looks (EU-04), "nothing is offered while…"
  and "someone who turned it on can turn it off after the mailing address is taken away" (EU-05).
- A bad connection: the save gives up after 8 s, the switch goes back and a toast says it may not
  have saved, even with the menu closed. If only the reply was lost, the next open shows what was kept. `EmailUpdatesSwitch.test.jsx` covers it, and the keyboard.
- Deleting the answer on uninstall: [contact-capture](contact-capture.md) CC-10.
- Sending the email itself: `scripts/lib/announce.test.js`.
- The website, which has no switch yet.
