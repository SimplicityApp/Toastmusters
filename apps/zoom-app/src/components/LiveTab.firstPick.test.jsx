import { Suspense, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '@testing-library/jest-dom';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer, useTimerTick } from '../context/TimerContext';
import LiveTab from './LiveTab';
import TimerTab from '../b/TimerTab';

vi.mock('../utils/zoomSdk', () => ({
  getVideoState: vi.fn().mockResolvedValue(null),
  setVideoState: vi.fn(),
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  clearVideoPipelines: vi.fn().mockResolvedValue({ ok: true, declined: false, ungranted: [], lostBackground: false }),
  isOverlayActive: vi.fn(() => false),
  getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
  getSdkStatus: vi.fn(() => ({ initialized: true, available: false, sdkExists: false, missingApis: [], apiCount: 0 })),
  setLogCallback: vi.fn(),
  getOverlayMode: vi.fn(() => 'camera'),
  setOverlayMode: vi.fn().mockResolvedValue(undefined),
  getOverlayTimePosition: vi.fn(() => ({ x: 0.18, y: 0.3 })),
  setOverlayTimePosition: vi.fn(),
  getOverlayTimeScale: vi.fn(() => 0.18),
  setOverlayTimeScale: vi.fn((scale) => scale),
  OVERLAY_TIME_SCALE_MIN: 0.06,
  OVERLAY_TIME_SCALE_MAX: 0.45,
  OVERLAY_TIME_SCALE_STEP: 0.09,
  isOverlayTimeVisible: vi.fn(() => true),
  setOverlayTimeVisible: vi.fn(),
  setOverlayTimeLabel: vi.fn(),
  setPopoutChangeCallback: vi.fn(),
  setShareChangeCallback: vi.fn(),
  setAppShare: vi.fn(),
  setAppPopout: vi.fn(),
  isAppShareActive: vi.fn(() => false),
  isAppPoppedOut: vi.fn(() => false),
  isVideoOverlayMode: vi.fn((mode) => mode !== 'stage'),
  getClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  setClubBadgePlacement: vi.fn((patch) => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true, ...patch })),
  resetClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  isClubBadgeMoved: vi.fn(() => false),
  getZoomParticipants: vi.fn().mockResolvedValue({ participants: [], role: 'host', restricted: false }),
  getCardFileUrl: vi.fn((file) => `/cards/${file}`),
  notifyCardImagesChanged: vi.fn(),
  preloadBackgroundImages: vi.fn(),
  notifyOwnBackgroundChanged: vi.fn(),
  applyOwnBackground: vi.fn(),
  removeOwnBackground: vi.fn(),
  openExternalUrl: vi.fn(async () => true),
  OVERLAY_MODE_CARD: 'card',
  OVERLAY_MODE_CAMERA: 'camera',
  OVERLAY_MODE_STAGE: 'stage',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(async () => ({ identified: false })),
  getSessionToken: vi.fn(() => null),
}));

/**
 * #374: a role picked the instant the panel is drawn stays picked, in both
 * looks. The panel is rendered without act(), as in Zoom: act() runs the effects
 * before it returns, which hides the moment between the first draw and the
 * effects. The pick comes from AtDraw's layout effect. React runs layout effects
 * as part of the draw, the tab's before AtDraw's, and plain effects only after
 * them all, so the pick lands in that moment however fast the draw is.
 */
const LOOKS = {
  'today\'s look': {
    view: () => <LiveTab />,
    iceBreakerRules: /Timing rules: Green: 4 minutes, Yellow: 5 minutes, Red: 6 minutes/,
    picker: () => document.querySelector('select'),
    shown: () => document.querySelector('select').value,
    pick: (role) => {
      const select = document.querySelector('select');
      select.value = role;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    },
  },
  // A guard, not a reproduction: this look passes without the fix too. Opening the
  // list is a click of its own, and React runs the waiting effects for it, so the
  // role was never lost here. Kept so that it stays that way.
  'the new look': {
    view: () => <TimerTab onGoToAgenda={() => {}} onOpenRules={() => {}} />,
    iceBreakerRules: /Green 4:00 · Yellow 5:00 · Red 6:00/,
    picker: () => roleButton(),
    shown: () => roleButton().getAttribute('aria-label').match(/^Timing role: (.*)\. Change role$/)[1],
    pick: async (role) => {
      roleButton().click();
      const option = () => [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent.startsWith(role));
      // A microtask at a time: no timer and no effect of React's own gets in between.
      for (let i = 0; i < 20 && !option(); i += 1) await null;
      option().click();
    },
  },
};
const roleButton = () => document.querySelector('button[aria-label^="Timing role"]');

describe.each(Object.entries(LOOKS))('Zoom app, %s: a role picked as soon as the picker is drawn (#374)', (_, look) => {
  let root;
  let container;
  let setLoading;
  const ctx = {};

  function Probe() {
    Object.assign(ctx, useTimer(), useTimerTick());
    return null;
  }

  /** After the tab, so its layout effect runs after the tab's own. */
  function AtDraw({ onDraw }) {
    useLayoutEffect(() => { onDraw(); }, [onDraw]);
    return null;
  }

  /**
   * Another tab, in the shell's Suspense boundary: while its code loads, React
   * hides the Timer tab but keeps it mounted, and runs its layout effects again
   * if it comes back.
   */
  function OtherTab() {
    const [loading, set] = useState(false);
    setLoading = set;
    if (loading) throw new Promise(() => {});
    return null;
  }

  /** Past every effect and the renders they ask for. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  /** Draw the panel, calling `onDraw` as part of the first draw, with the role picker in the document. */
  async function draw(onDraw = () => {}) {
    const drawn = vi.fn(onDraw);
    root.render(
      <ToastProvider>
        <TimerProvider>
          <Probe />
          <Suspense fallback={null}>
            {look.view()}
            <OtherTab />
          </Suspense>
          <AtDraw onDraw={drawn} />
        </TimerProvider>
      </ToastProvider>
    );
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledTimes(1));
    await settled();
  }

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(async () => {
    root.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    container.remove();
    vi.unstubAllGlobals();
  });

  it('keeps the role in the picker, in the rules line and on the timer', async () => {
    await draw(() => look.pick('Ice Breaker'));

    expect(look.shown()).toBe('Ice Breaker');
    expect(ctx.currentSpeaker).toEqual({ name: '', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'] });
    expect(container.textContent).toMatch(look.iceBreakerRules);
  });

  it('sets the default role when nothing is picked', async () => {
    await draw();

    expect(look.shown()).toBe('Standard Speech');
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Standard Speech' });
  });

  it('leaves a speech restored after a reload alone', async () => {
    const now = Date.now();
    localStorage.setItem('toastmaster_timer_session', JSON.stringify({
      speaker: { name: 'Bea', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'] },
      activeSpeakerId: null,
      running: true,
      baseElapsed: 0,
      startedAt: now - 65000,
      savedAt: now,
    }));
    await draw();

    expect(look.shown()).toBe('Ice Breaker');
    expect(ctx.currentSpeaker).toMatchObject({ name: 'Bea', role: 'Ice Breaker' });
    expect(ctx.isRunning).toBe(true);
    expect(ctx.elapsedTime).toBeGreaterThanOrEqual(65);
  });

  it('does not set the default role again when the tab is hidden and shown', async () => {
    await draw();
    await look.pick('Ice Breaker');
    await vi.waitFor(() => expect(ctx.currentSpeaker.role).toBe('Ice Breaker'));
    const picked = ctx.currentSpeaker;

    flushSync(() => setLoading(true));
    expect(look.picker()).not.toBeVisible();
    flushSync(() => setLoading(false));
    expect(look.picker()).toBeVisible();

    await settled();
    expect(look.shown()).toBe('Ice Breaker');
    expect(ctx.currentSpeaker).toBe(picked);
  });
});
