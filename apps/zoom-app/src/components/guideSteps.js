/**
 * The guided tour's steps, one list per look, in the order the eye meets the
 * panel. Each `id` names the element carrying the same `data-tour` value; a
 * step whose element is not on the page is left out (the Timer tab's parts
 * while another tab is open, say). `with` names more elements the ring takes
 * in when they are there, so the card does not cover what the step talks about.
 * `flag` names a release flag the step needs: with the flag off the step is
 * dropped before the tour starts (guideStepsFor), so the tour never waits for
 * an element that cannot come.
 *
 * Each tour ends on the menu it can be taken again from.
 */

/** The POLL tab, last in the tab row in both looks (locked until polls and Pro are the user's). */
const POLL_BODY =
  'When the meeting ends, run the vote here: Best Table Topics Speaker, Best Speaker and Best Evaluator, filled in with the speakers you timed. Running a poll is Pro; voting is free.';

/** Design B: the new-look banner's "Learn more", and ⋯ → Take the tour. */
export const NEW_LOOK_STEPS = Object.freeze([
  {
    id: 'tabs',
    title: 'Agenda, Timer, Report',
    body: 'Plan the meeting in Agenda, run it in Timer, and find every speech’s time in Report.',
  },
  {
    id: 'poll-tab',
    title: 'Poll, at the end',
    body: POLL_BODY,
  },
  {
    id: 'speaker',
    title: 'Speaker and role, on the timer',
    body: "Pick who's speaking and their role right on the card: the role sets when green, yellow and red show. Your agenda's speakers are in the list, and you can add someone on the spot.",
  },
  {
    id: 'preview',
    with: ['swatches'],
    title: 'Your video, in small',
    body: 'This box shows what your video shows. Drag the time to move it, point at it to resize or hide it, and tap a colour below to try it on your video.',
  },
  {
    id: 'controls',
    title: 'Start, then Finish',
    body: 'Start runs the timer and colours your video. Finish saves the speech to Report; Reset clears the timer.',
  },
  {
    id: 'look',
    title: 'Look & sound',
    body: 'Your settings live here: what shows on your video, the cards, sounds, and what shows between speeches. Each row opens its own sheet.',
  },
  {
    id: 'more',
    title: 'More, under ⋯',
    body: 'Roles & timing rules, clearing the timer from your video, the how-to videos, and this tour again any time.',
  },
]);

/** Today's panel: the "New here?" note, and the display menu → Take the tour. */
export const CLASSIC_STEPS = Object.freeze([
  {
    id: 'tabs',
    title: 'Agenda, Live, Report',
    body: 'Plan the meeting in Agenda, time it in Live, and find every speech’s time in Report.',
  },
  {
    id: 'poll-tab',
    title: 'Poll, at the end',
    body: POLL_BODY,
  },
  {
    id: 'speaker',
    title: 'Speaker and role',
    body: "Type who's speaking and pick their role: the role sets when green, yellow and red show. Your agenda's speakers come up as you type.",
  },
  {
    id: 'timer',
    with: ['swatches'],
    title: 'The timer and your video',
    body: 'The colour here is the colour on your video. Tap a colour under it to try it on your video before you start.',
  },
  {
    id: 'controls',
    title: 'Start, then Finish',
    body: 'START runs the timer and colours your video. STOP pauses it, FINISH saves the speech to Report, and RESET clears it.',
  },
  {
    id: 'display',
    title: 'Where the colour shows',
    body: 'Timer + Camera puts the colour behind you, Timer Only replaces your video, and Full-Screen Timer is for sharing. Clear Background takes the colour off. This tour is in the display menu any time.',
  },
]);

/** The steps for a look: 'new' is design B, 'classic' is today's panel. */
export const GUIDE_STEPS = Object.freeze({ new: NEW_LOOK_STEPS, classic: CLASSIC_STEPS });

const NO_STEPS = Object.freeze([]);

/**
 * A look's steps with the release flags they need: a step with `flag` stays
 * only while that flag is on.
 *
 * @param {'new' | 'classic'} look
 * @param {Record<string, boolean>} [flags] - e.g. `{ polls: true }`
 */
export function guideStepsFor(look, flags = {}) {
  const steps = GUIDE_STEPS[look] ?? NO_STEPS;
  return steps.filter((step) => !step.flag || flags[step.flag] === true);
}
