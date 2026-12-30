import { SECONDS_ARROW_STEP, secondsArrowProps } from '../timeStep.js';

/** A number input with the props wired as React would wire them. */
function secondsInput(value) {
  const input = document.createElement('input');
  Object.assign(input, { type: 'number', min: '0', max: '59', step: String(secondsArrowProps.step), value: String(value) });
  const on = { pointerdown: 'onPointerDown', pointerup: 'onPointerUp', pointerleave: 'onPointerLeave', keydown: 'onKeyDown', keyup: 'onKeyUp' };
  for (const [type, prop] of Object.entries(on)) input.addEventListener(type, secondsArrowProps[prop]);
  return input;
}

const press = (input, key) => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key }));
  // What the browser does with an arrow key, at the step it finds.
  if (key === 'ArrowUp') input.stepUp();
  if (key === 'ArrowDown') input.stepDown();
  input.dispatchEvent(new KeyboardEvent('keyup', { key }));
};

describe('secondsArrowProps', () => {
  it('moves by 15 seconds while an arrow is pressed', () => {
    expect(SECONDS_ARROW_STEP).toBe(15);
    const input = secondsInput(30);

    input.dispatchEvent(new Event('pointerdown'));
    input.stepUp();
    input.dispatchEvent(new Event('pointerup'));
    expect(input.value).toBe('45');

    press(input, 'ArrowDown');
    press(input, 'ArrowDown');
    expect(input.value).toBe('15');
  });

  it('leaves a typed second valid: before, between and after the arrows', () => {
    const input = secondsInput(20);
    expect(input.checkValidity()).toBe(true);

    press(input, 'ArrowUp');
    expect(input.value).toBe('30');
    input.value = '7';
    expect(input.checkValidity()).toBe(true);

    // Pressed, then dragged off the field: no pointerup reaches it.
    input.dispatchEvent(new Event('pointerdown'));
    input.dispatchEvent(new Event('pointerleave'));
    expect(input.checkValidity()).toBe(true);
  });

  it('does not touch the step for the keys that type a time', () => {
    const input = secondsInput(30);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
    expect(input.step).toBe('1');
  });
});
