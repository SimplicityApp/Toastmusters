import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UpgradeModal from './UpgradeModal';
import { trackEvent } from '../utils/posthog';
import { resolveZoomIdentity } from '../utils/zoomIdentity';
import {
  CLUB_STORAGE_KEY,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setFlags,
  setEntitlement,
  initClubFromCache,
  getEntitlement,
  loadPromptState,
  PRO_LAUNCH_PROMPT,
  PROMOTION,
  PROMOTION_PREVIEW_KEY,
} from '@toastmaster-timer/shared';

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn(), promptZoomAuthorize: vi.fn(), readZoomUserSummary: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(),
  refreshZoomIdentity: vi.fn(),
  getSessionToken: vi.fn(() => 'session-token'),
}));

const clubState = (over = {}) => ({
  ver: 1,
  club: { id: 'club-1', name: 'Downtown Speakers' },
  kit: null,
  presets: null,
  badge: null,
  timezone: null,
  plan: 'pro',
  entitled: true,
  status: 'active',
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  source: 'club',
  ...over,
});

function renderModal(props = {}) {
  const merged = { isOpen: true, onClose: vi.fn(), source: 'footer', onUpgraded: vi.fn(), ...props };
  render(<UpgradeModal {...merged} />);
  return merged;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetClubForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
  resolveZoomIdentity.mockResolvedValue({ identified: true, uid: 'u1' });
  global.fetch = vi.fn();
});

describe('the Pro announcement', () => {
  it.each(['footer', 'sounds', 'card_images', 'pro_launch'])(
    'is retired when the dialog opens from %s',
    (source) => {
      expect(loadPromptState().prompts[PRO_LAUNCH_PROMPT].resolution).toBeNull();
      renderModal({ source });
      expect(loadPromptState().prompts[PRO_LAUNCH_PROMPT].resolution).toBe('answered');
    }
  );

  it('is left alone while the dialog is closed', () => {
    renderModal({ isOpen: false });
    expect(loadPromptState().prompts[PRO_LAUNCH_PROMPT].resolution).toBeNull();
  });
});

describe('club code entry', () => {
  it('turns the device Pro and tells analytics which club', async () => {
    const user = userEvent.setup();
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ uid: 'u-1', ...clubState() }),
    });
    const props = renderModal();
    await screen.findByLabelText(/already on pro through your club/i);

    await user.type(screen.getByLabelText(/already on pro through your club/i), 'dtsp-7k2qm9');
    await user.click(screen.getByRole('button', { name: /activate/i }));

    // The modal switches to the club confirmation; the pricing is gone.
    expect(await screen.findByText('Downtown Speakers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /monthly/i })).not.toBeInTheDocument();

    const [path, init] = global.fetch.mock.calls[0];
    expect(path).toBe('/api/club/activate');
    expect(JSON.parse(init.body)).toMatchObject({ code: 'dtsp-7k2qm9' });
    expect(getEntitlement()).toMatchObject({ plan: 'pro', entitled: true, source: 'club' });
    expect(trackEvent).toHaveBeenCalledWith('club_code_activated', {
      surface: 'zoom',
      source: 'footer',
      club_id: 'club-1',
      places_used: null,
      via: 'typed',
    });
    expect(props.onUpgraded).toHaveBeenCalled();
  });

  // One uniform failure on the server means one line of copy here, and the
  // modal stays open so the code can be corrected in place.
  it('shows one line and keeps the field when the code is refused', async () => {
    const user = userEvent.setup();
    global.fetch.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'invalid_code' }) });
    renderModal();
    await screen.findByLabelText(/already on pro through your club/i);

    await user.type(screen.getByLabelText(/already on pro through your club/i), 'ZZZZ-999999');
    await user.click(screen.getByRole('button', { name: /activate/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "That code isn't active. Check with your club officer."
    );
    expect(screen.getByRole('button', { name: /monthly/i })).toBeInTheDocument();
    expect(localStorage.getItem(CLUB_STORAGE_KEY)).toBeNull();
    expect(trackEvent).toHaveBeenCalledWith('club_code_rejected', {
      surface: 'zoom',
      source: 'footer',
      reason: 'invalid_code',
    });
  });

  // The case the feature is sold on: no Zoom identity, no sign-in, just a code.
  it('offers the field to a guest who cannot buy', async () => {
    resolveZoomIdentity.mockResolvedValue({ identified: false, isGuest: true });
    renderModal();

    expect(await screen.findByText(/sign in to Zoom and add Toastmasters Timer/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/already on pro through your club/i)).toBeInTheDocument();
  });

  it('refuses to send an empty code', async () => {
    renderModal();
    await screen.findByLabelText(/already on pro through your club/i);

    expect(screen.getByRole('button', { name: /activate/i })).toBeDisabled();
  });
});

describe('the club-framed pitch', () => {
  it('sells the club, and sends the optional name with the purchase', async () => {
    const user = userEvent.setup();
    global.fetch.mockResolvedValue({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/cs_1' }) });
    renderModal();

    expect(await screen.findByText(/One Pro account for your whole club/i)).toBeInTheDocument();
    expect(screen.getByText(/brand kit on every timer card/i)).toBeInTheDocument();
    expect(screen.getByText(/Shared timing presets/i)).toBeInTheDocument();
    expect(screen.getByText(/saved to your club's archive/i)).toBeInTheDocument();
    expect(screen.getByText(/timer itself stays free/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/your club's name/i), 'Downtown Speakers');
    await user.click(screen.getByRole('button', { name: /monthly/i }));

    const [path, init] = global.fetch.mock.calls.find(([p]) => p === '/api/billing/checkout');
    expect(path).toBe('/api/billing/checkout');
    expect(JSON.parse(init.body)).toEqual({ interval: 'monthly', clubName: 'Downtown Speakers' });
  });

  it.each([
    ['lists Sounds once the sounds flag is on', true],
    ['leaves Sounds out while the sounds flag is off', false],
  ])('%s', async (_label, sounds) => {
    setFlags({ pro: true, sounds });
    renderModal();

    expect(await screen.findByText(/One Pro account for your whole club/i)).toBeInTheDocument();
    const line = screen.queryByText(/a chime when the card changes, and music during breaks/i);
    if (sounds) expect(line).toBeInTheDocument();
    else expect(line).not.toBeInTheDocument();
  });

  // Each AI read is sold only once its own flag is on: the roles read (#241)
  // can ship before or after the agenda's.
  it.each([
    ['lists both AI reads while agenda_ai and roles_ai are on', { agenda_ai: true, roles_ai: true }],
    ['lists the roles read alone while only roles_ai is on', { agenda_ai: false, roles_ai: true }],
    ['lists the agenda read alone while only agenda_ai is on', { agenda_ai: true, roles_ai: false }],
    ['lists neither AI read while both flags are off', { agenda_ai: false, roles_ai: false }],
  ])('%s', async (_label, flags) => {
    setFlags({ pro: true, ...flags });
    renderModal();

    expect(await screen.findByText(/One Pro account for your whole club/i)).toBeInTheDocument();
    const agendaLine = screen.queryByText('AI reads any agenda: paste it, or upload a photo or a file');
    const rolesLine = screen.queryByText('AI turns a meeting guide or timing card into your roles');
    if (flags.agenda_ai) expect(agendaLine).toBeInTheDocument();
    else expect(agendaLine).not.toBeInTheDocument();
    if (flags.roles_ai) expect(rolesLine).toBeInTheDocument();
    else expect(rolesLine).not.toBeInTheDocument();
  });

  // A buyer stopped at a required field is a sale lost; the club is minted with
  // a placeholder instead.
  it('checks out with the field left empty and sends no key at all', async () => {
    const user = userEvent.setup();
    global.fetch.mockResolvedValue({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/cs_1' }) });
    renderModal();

    await user.click(await screen.findByRole('button', { name: /yearly/i }));

    const [, init] = global.fetch.mock.calls.find(([p]) => p === '/api/billing/checkout');
    expect(JSON.parse(init.body)).toEqual({ interval: 'yearly' });
  });
});

// The launch offer (packages/shared/promotion.js), through its dev preview,
// and the shipped PROMOTION at a pinned date: dark before it starts, its own
// line while it runs.
describe('the launch offer beside the prices', () => {
  const day = 24 * 60 * 60 * 1000;
  const offer = (over = {}) => ({
    id: 'offer-test',
    starts: new Date(Date.now() - day).toISOString(),
    ends: new Date(Date.now() + day).toISOString(),
    lead: 'Launch price:',
    text: 'Pro for your club at an introductory price.',
    checkoutLine: 'Launch price applied at checkout.',
    terms: 'Renews at the regular price.',
    link: { label: 'See the offer', url: 'https://www.toastmusters.com/pro#offer' },
    ...over,
  });

  it('shows its line while it runs and pro is on', async () => {
    localStorage.setItem(PROMOTION_PREVIEW_KEY, JSON.stringify(offer()));
    setFlags({ pro: true });
    renderModal();

    expect(await screen.findByTestId('promotion-line')).toHaveTextContent('Launch price applied at checkout.');
    expect(screen.getByRole('button', { name: /monthly/i })).toBeInTheDocument();
  });

  it.each([
    ['pro is off', offer(), { pro: false }],
    ['the offer has ended', offer({ ends: new Date(Date.now() - 1000).toISOString() }), { pro: true }],
    ['its copy is still a placeholder', offer({ checkoutLine: '[OWNER: write me]' }), { pro: true }],
  ])('shows nothing while %s', async (_label, promotion, flags) => {
    localStorage.setItem(PROMOTION_PREVIEW_KEY, JSON.stringify(promotion));
    setFlags(flags);
    renderModal();

    expect(await screen.findByText(/One Pro account for your whole club/i)).toBeInTheDocument();
    expect(screen.queryByTestId('promotion-line')).not.toBeInTheDocument();
  });

  describe('the shipped offer', () => {
    afterEach(() => vi.useRealTimers());
    const at = (ms) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(ms);
    };

    it('shows nothing before it starts', async () => {
      at(PROMOTION.starts ? Date.parse(PROMOTION.starts) - 60_000 : Date.now());
      setFlags({ pro: true });
      renderModal();

      expect(await screen.findByText(/One Pro account for your whole club/i)).toBeInTheDocument();
      expect(screen.queryByTestId('promotion-line')).not.toBeInTheDocument();
    });

    it.runIf(PROMOTION.starts)('shows its own line while it runs', async () => {
      at(Date.parse(PROMOTION.starts) + day);
      setFlags({ pro: true });
      renderModal();

      expect(await screen.findByTestId('promotion-line')).toHaveTextContent(PROMOTION.checkoutLine);
    });
  });
});

describe('a club whose Pro has ended', () => {
  beforeEach(() => {
    setFlags({ pro: true });
    localStorage.setItem(
      CLUB_STORAGE_KEY,
      JSON.stringify({
        uid: 'u-1',
        lastRefreshAt: Date.now(),
        ...clubState({ plan: 'free', entitled: false, status: 'canceled', source: 'none' }),
      })
    );
    initClubFromCache();
  });

  // Nothing is hard-deleted, and the device still knows which club to check, so
  // the modal names it rather than pretending the last six months did not happen.
  it('names the club, keeps the code field, and offers the pricing again', async () => {
    renderModal();

    expect(await screen.findByText(/Downtown Speakers's Pro has ended/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /monthly/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/already on pro through your club/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith('club_lapsed_shown', {
        surface: 'zoom',
        source: 'footer',
        club_id: 'club-1',
      })
    );
  });
});

describe('an account already in a club', () => {
  beforeEach(() => {
    localStorage.setItem(CLUB_STORAGE_KEY, JSON.stringify({ uid: 'u-1', lastRefreshAt: Date.now(), ...clubState() }));
    initClubFromCache();
    // What syncClubWithIdentity applies once the identity has resolved.
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false, source: 'club' });
  });

  it('opens on the club, not the pricing', async () => {
    renderModal();

    expect(await screen.findByText('Downtown Speakers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /yearly/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/already on pro through your club/i)).not.toBeInTheDocument();
  });

  it('reports the plan source on open, so buyers and activated timers can be told apart', async () => {
    renderModal();

    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith('upgrade_prompt_shown', {
        source: 'footer',
        plan: 'pro',
        plan_source: 'club',
      })
    );
  });

  it('leaves the club, after asking, and returns to the pricing', async () => {
    const user = userEvent.setup();
    localStorage.setItem('toastmaster_role_rules', '{"Evaluator":{}}');
    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ left: true }) });
    renderModal();

    await user.click(await screen.findByRole('button', { name: /^leave downtown speakers/i }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /^leave$/i }));

    await waitFor(() => expect(localStorage.getItem(CLUB_STORAGE_KEY)).toBeNull());
    expect(getEntitlement()).toMatchObject({ plan: 'free', entitled: false });
    expect(await screen.findByRole('button', { name: /monthly/i })).toBeInTheDocument();
    // The device's own presets were never written over, so leaving cannot take
    // them away.
    expect(localStorage.getItem('toastmaster_role_rules')).toBe('{"Evaluator":{}}');
    expect(trackEvent).toHaveBeenCalledWith('club_left', { surface: 'zoom', source: 'footer', club_id: 'club-1' });
  });
});

/**
 * Setting up the club from inside Zoom.
 *
 * Zoom is the main distribution channel, so an officer who never visits the web
 * site has to be able to do this. Before it, a buyer here had no way to learn
 * their own club code: the code was rendered on one browser-only page.
 */
describe('setting up a club', () => {
  // The modal only opens while pro is released, and a Pro plan counts only then.
  beforeEach(() => setFlags({ pro: true }));

  const createdResponse = (over = {}) => ({
    uid: 'u-1',
    created: true,
    code: 'DTSP-7K2QM9',
    shareUrl: 'https://www.example.test/pro/DTSP-7K2QM9',
    ...clubState({ role: 'admin', source: 'subscription' }),
    ...over,
  });

  it('offers the card to a subscriber who has no club', async () => {
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', source: 'subscription' });
    renderModal();

    expect(await screen.findByRole('button', { name: /set up my club/i })).toBeInTheDocument();
  });

  it('stays hidden from a device that is Pro through somebody else’s club', async () => {
    localStorage.setItem(CLUB_STORAGE_KEY, JSON.stringify({ uid: 'u-1', lastRefreshAt: Date.now(), ...clubState({ role: 'member' }) }));
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false, source: 'club' });
    renderModal();

    await screen.findByText('Downtown Speakers');
    expect(screen.queryByRole('button', { name: /set up my club/i })).not.toBeInTheDocument();
  });

  it('creates the club and shows the code and the invite link', async () => {
    const user = userEvent.setup();
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', source: 'subscription' });
    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => createdResponse() });
    renderModal();

    await user.type(await screen.findByLabelText(/your club's name/i), 'Downtown Speakers');
    await user.click(screen.getByRole('button', { name: /set up my club/i }));

    expect(await screen.findByDisplayValue('DTSP-7K2QM9')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://www.example.test/pro/DTSP-7K2QM9')).toBeInTheDocument();

    const [path, init] = global.fetch.mock.calls.find(([p]) => p === '/api/club/create');
    expect(path).toBe('/api/club/create');
    expect(JSON.parse(init.body)).toMatchObject({ clubName: 'Downtown Speakers' });
    expect(trackEvent).toHaveBeenCalledWith('club_created', {
      surface: 'zoom',
      source: 'self_serve',
      club_id: 'club-1',
      created: true,
    });
  });

  it('names a refusal the officer can act on', async () => {
    const user = userEvent.setup();
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', source: 'subscription' });
    global.fetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'no_billing_account' }) });
    renderModal();

    await user.click(await screen.findByRole('button', { name: /set up my club/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot find your payment yet/i);
    expect(trackEvent).toHaveBeenCalledWith('club_create_failed', {
      surface: 'zoom',
      source: 'footer',
      reason: 'no_billing_account',
    });
  });

  // The console is a web page, and inside Zoom this app is served from
  // zoom.<domain> — a host that routes every path back to this app.
  it('opens the console on the web host, never the Zoom one', async () => {
    const user = userEvent.setup();
    const { openExternalUrl } = await import('../utils/zoomSdk');
    localStorage.setItem(
      CLUB_STORAGE_KEY,
      JSON.stringify({
        uid: 'u-1',
        lastRefreshAt: Date.now(),
        ...clubState({ role: 'admin', code: 'DTSP-7K2QM9', shareUrl: 'https://www.example.test/pro/DTSP-7K2QM9' }),
      })
    );
    initClubFromCache();
    renderModal();

    global.fetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Not found' }) });
    await user.click(await screen.findByRole('button', { name: /manage your club/i }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://www.example.test/club/admin'));
  });

  // The browser shares no cookie with Zoom, so the console opens through a
  // one-time link that signs it in as this account (worker/auth-handoff.js).
  it('opens the console signed in when the Worker hands off, and plain when it cannot', async () => {
    const user = userEvent.setup();
    const { openExternalUrl } = await import('../utils/zoomSdk');
    openExternalUrl.mockResolvedValue(true);
    localStorage.setItem(
      CLUB_STORAGE_KEY,
      JSON.stringify({
        uid: 'u-1',
        lastRefreshAt: Date.now(),
        ...clubState({ role: 'admin', code: 'DTSP-7K2QM9', shareUrl: 'https://www.example.test/pro/DTSP-7K2QM9' }),
      })
    );
    initClubFromCache();
    renderModal();

    const signedIn = 'https://www.example.test/api/auth/handoff?t=abc&to=%2Fclub%2Fadmin';
    global.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ url: signedIn }) });
    await user.click(await screen.findByRole('button', { name: /manage your club/i }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(signedIn));
    const [path, init] = global.fetch.mock.calls.find(([url]) => url === '/api/auth/handoff');
    expect(path).toBe('/api/auth/handoff');
    expect(JSON.parse(init.body)).toEqual({ returnTo: '/club/admin' });
    expect(trackEvent).toHaveBeenCalledWith('club_admin_opened', {
      surface: 'zoom',
      via: 'upgrade_modal',
      signed_in: true,
      handoff_reason: null,
    });

    openExternalUrl.mockClear();
    global.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(screen.getByRole('button', { name: /manage your club/i }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://www.example.test/club/admin'));
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenLastCalledWith('club_admin_opened', {
      surface: 'zoom',
      via: 'upgrade_modal',
      signed_in: false,
      handoff_reason: 'network',
    });
  });
});
