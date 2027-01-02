/** How many seconds one press of a time field's arrows moves the time (#335). */
export const SECONDS_ARROW_STEP = 15;

/** How long the time fields rest before a speech under way takes what was typed (#384). */
export const TYPING_PAUSE_MS = 1000;

const TYPED_STEP = 1;

const setStep = (step) => (event) => {
  event.currentTarget.step = String(step);
};

/**
 * Props for a number input that holds seconds: its arrows, clicked or on the
 * keyboard, go to the next multiple of 15, and any second can still be typed.
 *
 * The step is 15 only while an arrow is pressed. Left at 15, the browser calls
 * a typed 0:20 invalid: it says so in a tooltip and to a screen reader, and it
 * can refuse to submit a form. The browser reads the step after these
 * handlers have run, so it moves by the one they set.
 */
export const secondsArrowProps = {
  step: TYPED_STEP,
  onPointerDown: setStep(SECONDS_ARROW_STEP),
  onPointerUp: setStep(TYPED_STEP),
  onPointerLeave: setStep(TYPED_STEP),
  onKeyDown: (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') setStep(SECONDS_ARROW_STEP)(event);
  },
  onKeyUp: setStep(TYPED_STEP),
};
