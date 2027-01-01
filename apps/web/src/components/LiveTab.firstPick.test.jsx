import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer } from '../context/TimerContext';
import LiveTab from './LiveTab';

/**
 * #374: a role picked the instant the page is drawn stays picked. The page is
 * rendered without act(), as in a browser: act() runs the effects before it
 * returns, which hides the moment between the first draw and the effects. A
 * MutationObserver runs straight after the draw, inside that moment every time.
 */
describe('web Live tab: a role picked as soon as the picker is drawn (#374)', () => {
  let root;
  let container;
  let observer;
  const ctx = {};

  function Probe() {
    Object.assign(ctx, useTimer());
    return null;
  }

  const picker = () => container.querySelector('select');

  /** Draw the page, calling `onDraw` once, the moment the role picker is in the document. */
  async function draw(onDraw = () => {}) {
    const drawn = vi.fn(onDraw);
    observer = new MutationObserver(() => {
      if (!picker()) return;
      observer.disconnect();
      drawn();
    });
    observer.observe(container, { childList: true, subtree: true });
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <TimerProvider>
            <Probe />
            <LiveTab />
          </TimerProvider>
        </ToastProvider>
      </MemoryRouter>
    );
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledTimes(1));
    // Past every effect and the renders they ask for.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  function pick(role) {
    picker().value = role;
    picker().dispatchEvent(new Event('change', { bubbles: true }));
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(async () => {
    observer.disconnect();
    root.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    container.remove();
    window.history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  });

  it('keeps the role in the picker, in "Timing rules" and on the timer', async () => {
    await draw(() => pick('Ice Breaker'));

    expect(picker()).toHaveValue('Ice Breaker');
    expect(ctx.currentSpeaker).toEqual({ name: '', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'] });
    expect(container.textContent).toMatch(/Timing rules: Green: 4 minutes, Yellow: 5 minutes, Red: 6 minutes/);
  });

  it('sets the default role when nothing is picked', async () => {
    await draw();

    expect(picker()).toHaveValue('Standard Speech');
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Standard Speech' });
  });

  it('loads a "Time this" link and strips it from the address', async () => {
    window.history.pushState({}, '', '/timer/app?role=Table%20Topics%20Speech&name=A%20perfect%20day');
    await draw();

    expect(picker()).toHaveValue('Table Topics Speech');
    expect(ctx.currentSpeaker).toMatchObject({ name: 'A perfect day', role: 'Table Topics Speech' });
    expect(window.location.search).toBe('');
  });
});
