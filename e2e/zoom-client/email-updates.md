---
id: email-updates
title: "Email me about new features?" (#296)
status: draft
covers:
  - apps/zoom-app/src/components/EmailUpdatesModal.jsx
  - apps/zoom-app/src/hooks/useEmailUpdates.js
  - apps/zoom-app/src/utils/emailUpdates.js
  - packages/shared/emailUpdates.js
  - worker/email-updates.js
automated:
  - apps/zoom-app/src/components/EmailUpdatesModal.test.jsx
  - packages/shared/__tests__/promptScheduler.test.js
  - worker/email-updates.test.js
  - worker/session.test.js
  - scripts/lib/announce.test.js
  - e2e/zoom.email-updates.spec.js
needs:
  - dev deployed with the ANNOUNCE_POSTAL_ADDRESS secret set (a test address; delete it after the run,
    dev is what Zoom's reviewers use)
  - an account whose contact is stored on dev (`contact:zoom:<uid>`, see [contact-capture](contact-capture.md))
  - wrangler access to the PROFILES KV namespace (dev)
  - the club question already answered on this device, or three days since it was asked
verified_at: never
verified_on: never
---

# "Email me about new features?" (#296)

The app asks for a yes to email about the app, and keeps it with its date. Announcement email goes
only to people with that yes (`docs/EMAIL_ANNOUNCEMENTS.md`, "Consent"). The Worker decides who may
be asked: `emailUpdates` on `POST /api/zoom/session` is `{ status, postalAddress }` with status
`ask`, `on` or `off`, or null where there is nothing to offer. The answer goes to
`POST /api/zoom/email-updates` and lands in `optin:zoom:<uid>` (a yes) or `optout:zoom:<uid>` (a no).

To start over, delete both keys and set `toastmaster_prompts` back to its value from before.

## Purpose
Catches a question that interrupts a speech, an answer that is lost, a yes recorded for someone who
did not press Yes, and a "no" that a later campaign would ignore.

## Steps

### EU-01 · auto · Asked after the third speech, not during one
Do: open the dev app as an account with a stored contact and no answer. Time and finish three
short speeches. After the third, wait; then start a fourth before the window would show, on a
second run.
Expect: about 2.5 s after the third FINISH a window "Email me about new features?" shows, with what
the emails are for, the mailing address, hello@toastmusters.com, and **No thanks** beside **Yes,
email me**. Nothing is ticked. With a speech running it waits until the timer stops.
Evidence: screenshot; PostHog `periodic_prompt_shown` with `prompt: email_updates`.

### EU-02 · auto · A yes is kept with its date and wording
Do: press **Yes, email me**. Read `optin:zoom:<uid>`.
Expect: "Thank you! …", and the window closes by itself. The key holds `optedInAt` (now) and
`wording`, and no address. Reopening the app and timing more speeches does not ask again.
Evidence: KV value; `reqs.sh` shows `POST /api/zoom/email-updates` 200; PostHog
`email_updates_answered` with `answer: yes`, `source: prompt`.

### EU-03 · auto · The menu shows it and stops it
Do: footer → Feedback → **Email updates: on** → **Stop the emails**. Read `optout:zoom:<uid>`.
Expect: "OK, we won't email you about the app." The key exists. Reopened, the menu reads
**Email updates: off**, and pressing Yes there removes the key again.
Evidence: KV values; screenshots of the menu in both states.

### EU-04 · auto · Nothing without a mailing address
Do: delete the ANNOUNCE_POSTAL_ADDRESS secret on dev and reopen the app.
Expect: for an account without a yes, the session answers `emailUpdates: null`; the Feedback menu
has only Send feedback and Rate the app; no question after three speeches. An account that said yes
still sees **Email updates: on** and can stop them.
Evidence: `reqs.sh` session response; screenshot of the menu.

## Not covered
- Never run in Zoom. The change (2026-12-22, `feat/296-email-opt-in`) is an ordinary window in the
  panel and a request to the app's own host, with nothing on the Zoom-only surface (no SDK call, no
  link opened, no other host, no change to how the app loads or signs in).
  `e2e/zoom.email-updates.spec.js` stands in for every step, in Chromium and WebKit, against the
  Worker's own code: "asked after the third speech…" in both looks (EU-01 to EU-03), "No thanks is
  kept as an opt-out…" (EU-03), "nothing is asked or offered while…" (EU-04). That it waits while a
  speech runs is `PeriodicPrompts`' rule for every prompt.
- A bad connection: the window can be closed while an answer is on its way, the save gives up after
  8 s, and a failure shows in the window or, once it is closed, as a toast. Also the keyboard (focus
  moves in, Tab stays, Escape closes). `EmailUpdatesModal.test.jsx` covers both, in both looks.
- Deleting the answer on uninstall: [contact-capture](contact-capture.md) CC-10.
- Sending the email itself: `scripts/lib/announce.test.js`.
- The website, which does not ask yet.
