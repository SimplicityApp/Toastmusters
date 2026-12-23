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

The footer's Feedback menu holds a switch, off until the user turns it on, and "Learn more" with the
full words. Announcement email goes only to people who turned it on (`docs/EMAIL_ANNOUNCEMENTS.md`,
"Consent"). The Worker decides who is offered it: `emailUpdates` on `POST /api/zoom/session` is
`{ status, postalAddress }` with status `ask` (never answered), `on` or `off`, or null where there is
nothing to offer. The answer goes to `POST /api/zoom/email-updates` and lands in `optin:zoom:<uid>`
(on) or `optout:zoom:<uid>` (off).

To start over, delete both keys and remove `toastmaster_email_switch_seen` from local storage.

## Purpose
Catches a switch that starts on, a yes recorded for someone who did not press it, an answer that is
lost while the switch says otherwise, and an "off" that a later campaign would ignore.

## Steps

### EU-01 · auto · A dot after three speeches, and nothing pops up
Do: open the dev app as an account with a stored contact and no answer. Time and finish three short
speeches, waiting 5 s after the third. Open Feedback.
Expect: no window appears. After the third FINISH a small red dot sits on the Feedback icon. Opening
the menu clears it, and it stays gone after a reload.
Evidence: screenshots of the footer before and after.

### EU-02 · auto · Off by default; turning it on keeps the date and wording
Do: in the Feedback menu, look at **Email me about new features**, then press it. Read
`optin:zoom:<uid>`.
Expect: it is off, with "And offers, now and then." and **Learn more** under it. Pressed, it turns
on, the menu stays open and a toast says "Thank you! We'll email you when there's something new."
The key holds `optedInAt` (now) and `wording`, and no address. After a reload it is still on.
Evidence: KV value; `reqs.sh` shows `POST /api/zoom/email-updates` 200; PostHog
`email_updates_answered` with `answer: yes`, `source: switch`.

### EU-03 · auto · Turning it off
Do: press the switch again. Read `optout:zoom:<uid>`.
Expect: it turns off and a toast says "OK, we won't email you about the app." The key exists.
Turning it on once more removes it.
Evidence: KV values; screenshots of the switch in both states.

### EU-04 · auto · Learn more
Do: Feedback → **Learn more**. Press **No thanks**. Open it again and press **Yes, email me**.
Expect: a window on today's panel, a sheet on the new look, with what the emails are for, how to
stop, the mailing address and hello@toastmusters.com. No thanks closes it and changes no key. Yes
turns the switch on.
Evidence: screenshot of the window; KV value.

### EU-05 · auto · Nothing without a mailing address
Do: delete the ANNOUNCE_POSTAL_ADDRESS secret on dev and reopen the app.
Expect: for an account that never turned it on, the session answers `emailUpdates: null`, the menu
has only Send feedback and Rate the app, and there is no dot. An account that turned it on still
sees the switch and can turn it off.
Evidence: `reqs.sh` session response; screenshot of the menu.

## Not covered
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
