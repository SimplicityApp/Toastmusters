import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { recordSpeechFinished, resetFlagsForTests, resetPromptState, setFlags } from '@toastmaster-timer/shared';
import { ToastProvider } from './context/ToastContext';
import { TimerProvider } from './context/TimerContext';
import { setUserProperties, trackEvent } from './utils/posthog';
import { resolveZoomIdentity } from './utils/zoomIdentity';
import { isFreshDevice } from './utils/firstOpen';
import { GUIDE_AUTO_STARTED_KEY } from './hooks/useGuideAutoStart';
import App, { ClassicShell } from './App';
import { setNewLookChoice } from './hooks/useNewLook';

// Same stub as LiveTab.test.jsx: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('./utils/zoomSdk', () => ({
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
vi.mock('./utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));
// Covered by their own tests; here they would only need more of the SDK stub.
vi.mock('./components/ZoomConnectionNotice', () => ({ default: () => null }));
vi.mock('./components/ContactCapture', () => ({ default: () => null }));
vi.mock('./components/PeriodicPrompts', () => ({ default: () => null }));
vi.mock('./utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(async () => ({ identified: false })),
  getSessionToken: vi.fn(() => null),
}));
vi.mock('./utils/firstOpen', () => ({ isFreshDevice: vi.fn(() => false) }));

async function renderShell() {
  render(
    <ToastProvider>
      <TimerProvider>
        <ClassicShell />
      </TimerProvider>
    </ToastProvider>
  );
  // The LIVE tab is lazy; let it land.
  await screen.findByRole('button', { name: /^Display mode:/ });
}

const tour = () => screen.queryByRole('dialog');

beforeEach(() => {
  localStorage.clear();
  setNewLookChoice(null);
  resetPromptState();
  resetFlagsForTests();
  setFlags({ new_look: false, pro: false });
  vi.clearAllMocks();
  resolveZoomIdentity.mockImplementation(async () => ({ identified: false }));
  isFreshDevice.mockImplementation(() => false);
});

describe("today's panel: the guided tour", () => {
  it('offers someone new the tour, and walks the LIVE tab from any tab', async () => {
    await renderShell();
    const note = screen.getByText('New here?').closest('[data-testid="announcement-banner"]');
    fireEvent.click(screen.getByRole('button', { name: 'REPORT' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Display mode:/ })).toBeNull());

    fireEvent.click(within(note).getByRole('button', { name: 'Take the tour' }));
    const card = await screen.findByRole('dialog', { name: 'Agenda, Live, Report' });
    expect(card).toHaveTextContent('1 of 6');
    expect(screen.getByRole('button', { name: /^Display mode:/ })).toBeInTheDocument();
    expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'classic', source: 'welcome' });
    expect(screen.queryByText('New here?')).toBeNull();

    for (const id of ['poll-tab', 'speaker', 'timer', 'controls', 'display']) {
      fireEvent.click(within(card).getByRole('button', { name: 'Next' }));
      expect(card).toHaveAttribute('data-step', id);
    }
    fireEvent.click(within(card).getByRole('button', { name: 'Done' }));
    expect(tour()).toBeNull();
    expect(trackEvent).toHaveBeenCalledWith('guide_closed', {
      surface: 'zoom',
      look: 'classic',
      source: 'welcome',
      step: 6,
      steps: 6,
      completed: true,
      how: 'done',
    });
  });

  it('runs again from the display menu any time, for someone who has timed speeches', async () => {
    recordSpeechFinished();
    await renderShell();
    expect(screen.queryByText('New here?')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Display mode:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Take the tour/ }));
    const card = await screen.findByRole('dialog', { name: 'Agenda, Live, Report' });
    expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'classic', source: 'menu' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(card).not.toBeInTheDocument();
  });
});

describe("today's panel: Try the new look", () => {
  it("today's panel stays the default with new_look on: tour, try, revert and back, all on this device", async () => {
    setFlags({ new_look: true, pro: false });
    render(<App />);
    const offer = await screen.findByTestId('new-look-try-banner');
    expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument();
    // One banner: no pre-launch "Coming soon" notice beside the offer.
    expect(screen.queryByText('Coming soon:')).toBeNull();

    fireEvent.click(within(offer).getByRole('button', { name: 'Take the tour' }));
    await screen.findByRole('dialog', { name: 'Agenda, Live, Report' });
    expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'classic', source: 'banner' });
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(within(screen.getByTestId('new-look-try-banner')).getByRole('button', { name: 'Try the new look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_tried', {
      surface: 'zoom',
      source: 'old_look_banner',
      took_tour: true,
    });
    await screen.findByTestId('timer-card');
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('new-look-banner')).getByRole('button', { name: 'Revert to old look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_reverted', expect.objectContaining({ source: 'banner' }));
    await screen.findByRole('navigation', { name: 'Tabs' });
    expect(screen.queryByTestId('new-look-try-banner')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use the new look' }));
    await screen.findByTestId('timer-card');
  });

  it('is not offered while new_look is off', async () => {
    recordSpeechFinished();
    setFlags({ new_look: false, pro: false });
    render(<App />);
    await screen.findByRole('button', { name: /^Display mode:/ });
    expect(screen.queryByTestId('new-look-try-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try the new look' })).toBeNull();
  });
});

describe("today's panel: the tour starts by itself for someone new, once", () => {
  const SIGNED_IN = { identified: true, isGuest: false, uid: 'u-new', token: 'tok' };
  // The first-open check (worker/seen.js), answering `newAccount`.
  const firstOpen = (newAccount) =>
    vi.fn(async (url) => {
      if (String(url).endsWith('/api/zoom/first-open')) return new Response(JSON.stringify({ newAccount }), { status: 200 });
      return new Response('{}', { status: 404 });
    });
  const firstOpenCalls = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/api/zoom/first-open'));

  afterEach(() => vi.unstubAllGlobals());

  it('on a fresh device with an account the Worker has never seen', async () => {
    isFreshDevice.mockImplementation(() => true);
    resolveZoomIdentity.mockImplementation(async () => SIGNED_IN);
    vi.stubGlobal('fetch', firstOpen(true));
    await renderShell();
    const card = await screen.findByRole('dialog', { name: 'Agenda, Live, Report' });
    expect(card).toHaveTextContent('1 of 6');
    expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'classic', source: 'auto' });
    expect(setUserProperties).toHaveBeenCalledWith({ first_open_auto_tour: true });
    expect(localStorage.getItem(GUIDE_AUTO_STARTED_KEY)).not.toBeNull();
    // One request, with the session token.
    expect(firstOpenCalls()).toHaveLength(1);
    expect(firstOpenCalls()[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer tok' } });
    // The "New here?" note would only offer it again.
    expect(screen.queryByText('New here?')).toBeNull();
  });

  it('not for an account the Worker has seen', async () => {
    isFreshDevice.mockImplementation(() => true);
    resolveZoomIdentity.mockImplementation(async () => SIGNED_IN);
    vi.stubGlobal('fetch', firstOpen(false));
    await renderShell();
    await waitFor(() => expect(firstOpenCalls()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tour()).toBeNull();
  });

  it.each([
    ['a device that has opened the app before', { fresh: false, session: SIGNED_IN }],
    ['a guest', { fresh: true, session: { identified: false, isGuest: true } }],
    ['an unidentified load', { fresh: true, session: { identified: false } }],
  ])('not for %s, which never even asks the Worker', async (_, { fresh, session }) => {
    isFreshDevice.mockImplementation(() => fresh);
    resolveZoomIdentity.mockImplementation(async () => session);
    vi.stubGlobal('fetch', firstOpen(true));
    await renderShell();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tour()).toBeNull();
    expect(firstOpenCalls()).toHaveLength(0);
    expect(trackEvent).not.toHaveBeenCalledWith('guide_opened', expect.anything());
  });

  it('not when the check fails', async () => {
    isFreshDevice.mockImplementation(() => true);
    resolveZoomIdentity.mockImplementation(async () => SIGNED_IN);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await renderShell();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tour()).toBeNull();
  });

  it('not twice on one device', async () => {
    localStorage.setItem(GUIDE_AUTO_STARTED_KEY, '1');
    isFreshDevice.mockImplementation(() => true);
    resolveZoomIdentity.mockImplementation(async () => SIGNED_IN);
    vi.stubGlobal('fetch', firstOpen(true));
    await renderShell();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tour()).toBeNull();
    expect(firstOpenCalls()).toHaveLength(0);
  });
});
