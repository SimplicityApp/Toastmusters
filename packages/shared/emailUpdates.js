/**
 * "Email me about new features": the words beside the switch in the Zoom app's
 * Feedback menu (`label`, `hint`) and behind its "Learn more" (the rest).
 *
 * Here rather than in the components, because a yes is stored with the id of the
 * words it answered (worker/email-updates.js), and that is what shows later
 * what someone agreed to. So never edit a wording that has been out: add one
 * with a new id, point EMAIL_UPDATES_WORDING at it, and keep the old one.
 *
 * What a request for consent has to say (CASL): what the emails are for, who
 * is asking with a mailing address and one more way to reach them, and that a
 * yes can be taken back. The switch says what for; Learn more says all of it.
 * The switch starts on (owner, 2026-12-29): a contact is stored as opted in under
 * DEFAULT_WORDING when we first learn their address, and can turn it off in the
 * app, from every email or in writing. The mailing address is not in this public repository; it is the Worker's
 * ANNOUNCE_POSTAL_ADDRESS, and without it nobody is offered the switch.
 */

export const EMAIL_UPDATES_SENDER = Object.freeze({
  name: 'Toastmusters Timer',
  contactEmail: 'hello@toastmusters.com',
});

export const EMAIL_UPDATES_WORDINGS = Object.freeze({
  '2026-12': Object.freeze({
    label: 'Email me about new features',
    hint: 'And offers, now and then.',
    title: 'Email me about new features?',
    body:
      "Now and then we'd write about new features, offers and important changes in the timer, " +
      'or to ask what you think. We use the email address on your Zoom account.',
    withdraw: 'You can stop any time: with the link in every email, or with the switch under Feedback.',
    yes: 'Yes, email me',
    no: 'No thanks',
  }),
  '2026-12-default': Object.freeze({
    label: 'Email me about new features',
    hint: 'On unless you turn it off.',
    title: 'Email me about new features?',
    body:
      "Unless you turn this off, we'll now and then write about new features, offers and important changes in the timer, " +
      'or to ask what you think. We use the email address on your Zoom account.',
    withdraw: 'You can stop any time: with the link in every email, or with the switch under Feedback.',
    yes: 'Yes, email me',
    no: 'No thanks',
  }),
});

/** The id of the wording the app shows today, and the one a default yes is stored under. */
export const EMAIL_UPDATES_WORDING = '2026-12-default';

export const EMAIL_UPDATES_ENDPOINT = '/api/zoom/email-updates';
