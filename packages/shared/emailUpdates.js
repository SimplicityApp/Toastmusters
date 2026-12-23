/**
 * "Email me about new features?": the words the app asks with.
 *
 * Here rather than in the dialog, because a yes is stored with the id of the
 * words it answered (worker/email-updates.js), and that is what shows later
 * what someone agreed to. So never edit a wording that has been out: add one
 * with a new id, point EMAIL_UPDATES_WORDING at it, and keep the old one.
 *
 * What a request for consent has to say (CASL): what the emails are for, who
 * is asking with a mailing address and one more way to reach them, and that a
 * yes can be taken back. The mailing address is not in this public repository;
 * it is the Worker's ANNOUNCE_POSTAL_ADDRESS, and without it nobody is asked.
 */

export const EMAIL_UPDATES_SENDER = Object.freeze({
  name: 'Toastmusters Timer',
  contactEmail: 'hello@toastmusters.com',
});

export const EMAIL_UPDATES_WORDINGS = Object.freeze({
  '2026-12': Object.freeze({
    title: 'Email me about new features?',
    body:
      "Now and then we'd write about new features, offers and important changes in the timer, " +
      'or to ask what you think. We use the email address on your Zoom account.',
    withdraw: 'You can stop any time: with the link in every email, or here under Feedback, Email updates.',
    yes: 'Yes, email me',
    no: 'No thanks',
  }),
});

/** The id of the wording the app shows today. */
export const EMAIL_UPDATES_WORDING = '2026-12';

export const EMAIL_UPDATES_ENDPOINT = '/api/zoom/email-updates';
