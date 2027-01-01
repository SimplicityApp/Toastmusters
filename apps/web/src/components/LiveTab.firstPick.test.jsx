import { Suspense, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer } from '../context/TimerContext';
import LiveTab from './LiveTab';

/**
 * #374: a role picked the instant the page is drawn stays picked. The page is
 * rendered without act(), as in a browser: act() runs the effects before it
 * returns, which hides the moment between the first draw and the effects. The
 * pick comes from AtDraw's layout effect. React runs layout effects as part of
 * the draw, the tab's before AtDraw's, and plain effects only after them all, so
 * the pick lands in that moment however fast the draw is.
 */
describe('web Live tab: a role picked as soon as the picker is drawn (#374)', () => {
  let root;
  let container;
  let setLoading;
  const ctx = {};

  function Probe() {
    Object.assign(ctx, useTimer());
    return null;
  }

  /** After the tab, so its layout effect runs after the tab's own. */
  function AtDraw({ onDraw }) {
    useLayoutEffect(() => { onDraw(); }, [onDraw]);
    return null;
  }

  /**
   * Another page, in App.jsx's Suspense boundary: while its code loads, React
   * hides this one but keeps it mounted, and runs its layout effects again if it
   * comes back.
   */
  function OtherPage() {
    const [loading, set] = useState(false);
    setLoading = set;
    if (loading) throw new Promise(() => {});
    return null;
  }

  const picker = () => container.querySelector('select');

  /** Past every effect and the renders they ask for. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  /** Draw the page, calling `onDraw` as part of the first draw, with the role picker in the document. */
  async function draw(onDraw = () => {}) {
    const drawn = vi.fn(onDraw);
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <TimerProvider>
            <Probe />
            <Suspense fallback={null}>
              <LiveTab />
              <OtherPage />
            </Suspense>
            <AtDraw onDraw={drawn} />
          </TimerProvider>
        </ToastProvider>
      </MemoryRouter>
    );
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledTimes(1));
    await settled();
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

  it('keeps a role picked over the one from a "Time this" link', async () => {
    window.history.pushState({}, '', '/timer/app?role=Table%20Topics%20Speech&name=A%20perfect%20day');
    await draw(() => pick('Ice Breaker'));

    expect(picker()).toHaveValue('Ice Breaker');
    // Not the name: this pick is earlier than any click, before the link's name is drawn.
    expect(ctx.currentSpeaker).toMatchObject({ role: 'Ice Breaker' });
    expect(window.location.search).toBe('');
  });

  it('does not set the default role again when the tab is hidden and shown', async () => {
    await draw();
    pick('Ice Breaker');
    await vi.waitFor(() => expect(ctx.currentSpeaker.role).toBe('Ice Breaker'));
    const picked = ctx.currentSpeaker;

    flushSync(() => setLoading(true));
    expect(picker()).not.toBeVisible();
    flushSync(() => setLoading(false));
    expect(picker()).toBeVisible();

    await settled();
    expect(picker()).toHaveValue('Ice Breaker');
    expect(ctx.currentSpeaker).toBe(picked);
  });
});
