import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import UpgradeModal from './UpgradeModal';
import ProFeatures, { soundsNote } from './ProFeatures';
import { trackEvent } from '../utils/posthog';
import { openExternalUrl } from '../utils/zoomSdk';
import { resolveZoomIdentity } from '../utils/zoomIdentity';
import { peekPanelRequest, resetPanelRequestsForTests, subscribePanelRequests } from '../utils/panelRequests';
import {
  CLUB_STORAGE_KEY,
  PRO_URL,
  initClubFromCache,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';

vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn(), promptZoomAuthorize: vi.fn(), readZoomUserSummary: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(),
  refreshZoomIdentity: vi.fn(),
  getSessionToken: vi.fn(() => 'session-token'),
}));

const GRANT = { plan: 'pro', status: 'granted', entitled: true, source: 'grant', currentPeriodEnd: null, cancelAtPeriodEnd: false };
const SUBSCRIPTION = { plan: 'pro', status: 'active', entitled: true, source: 'subscription', currentPeriodEnd: null, cancelAtPeriodEnd: false };

function renderModal(props = {}) {
  const merged = { isOpen: true, onClose: vi.fn(), source: 'footer', ...props };
  render(<UpgradeModal {...merged} />);
  return merged;
}

const features = () => screen.getByTestId('pro-features');
const featureTitles = () => within(features()).getAllByRole('listitem').map((row) => row.querySelector('p').textContent);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetClubForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
  resetPanelRequestsForTests();
  resolveZoomIdentity.mockResolvedValue({ identified: true, uid: 'u1' });
  global.fetch = vi.fn();
  setFlags({ pro: true, sounds: true });
});

describe('the Pro sheet for someone on Pro', () => {
  it("says what is in Pro, each part one click away, and asks no money of Pro given to the account", async () => {
    setEntitlement(GRANT);
    renderModal();
    expect(screen.getByText(/You.re on/)).toHaveTextContent("You're on Pro.");
    await waitFor(() => expect(featureTitles()).toContain('Follows you to every computer'));
    // The club leads. Your own cards are Pro (2026-12-09); timing rules are
    // free on one computer, so they come in only as what follows the account.
    expect(featureTitles()).toEqual(['Pro for your club', 'Sounds', 'Your own cards', 'Follows you to every computer']);
    expect(within(features()).getByText(/Up to 3 more people get Pro/)).toBeInTheDocument();
    expect(within(features()).getByText(/Timing rules, settings and your card pictures/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Your own cards' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open Timing rules/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Sounds' })).toBeInTheDocument();
    // Billing is a subscription's: none here, and a line saying why.
    expect(screen.queryByRole('button', { name: /Manage billing/ })).toBeNull();
    expect(screen.getByTestId('pro-billing-note')).toHaveTextContent('Nothing to pay: this Pro was given to your account.');
    expect(screen.getByRole('button', { name: /Take the Pro tour/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /See everything in Pro/ })).toBeInTheDocument();
  });

  it('lists AI agenda reading and polls only while their flags are on', () => {
    setFlags({ pro: true, sounds: false, agenda_ai: true, polls: true });
    setEntitlement(GRANT);
    resolveZoomIdentity.mockResolvedValue({ identified: false });
    renderModal();
    // Not signed in: nothing follows the account, so no "Follows you" row.
    expect(featureTitles()).toEqual(['Pro for your club', 'Your own cards', 'Agenda, read by AI', 'Meeting polls']);
  });

  it('keeps Manage billing for a subscription', () => {
    setEntitlement(SUBSCRIPTION);
    renderModal();
    expect(screen.getByRole('button', { name: /Manage billing/ })).toBeInTheDocument();
    expect(screen.queryByTestId('pro-billing-note')).toBeNull();
  });

  it('offers a Pro user with no club the code field ("Join my club with a code" leads here)', async () => {
    setEntitlement(GRANT);
    renderModal({ source: 'more_join_club' });
    expect(screen.getByLabelText('Join your club with a code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activate' })).toBeDisabled();
  });

  it('says a refused code once, under the code field', async () => {
    const user = userEvent.setup();
    setEntitlement(GRANT);
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }));
    renderModal({ source: 'more_join_club' });
    await user.type(screen.getByLabelText('Join your club with a code'), 'NOPE-123456');
    await user.click(screen.getByRole('button', { name: 'Activate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/isn.t active/);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows the club, and says the club pays, on a club device', () => {
    localStorage.setItem(
      CLUB_STORAGE_KEY,
      JSON.stringify({
        ver: 1, club: { id: 'c1', name: 'Downtown Speakers' }, kit: null, presets: null, badge: null, timezone: null,
        plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false, source: 'club',
      })
    );
    initClubFromCache();
    renderModal();
    expect(screen.getByText(/through/)).toHaveTextContent("You're on Pro through Downtown Speakers.");
    // The club is the first row, saying what it shares (the line above names it).
    expect(featureTitles()[0]).toBe('Your club');
    expect(within(features()).getByText(/Shared timing presets, your club.s branding/)).toBeInTheDocument();
    expect(featureTitles()).not.toContain('Pro for your club');
    expect(screen.getByTestId('pro-billing-note')).toHaveTextContent('Downtown Speakers pays for this Pro');
    expect(screen.queryByLabelText('Join your club with a code')).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave Downtown Speakers' })).toBeInTheDocument();
  });

  it.each([
    ['Open Sounds', 'sounds'],
    ['Open Your own cards', 'cards'],
    ['Open Agenda, read by AI', 'agenda'],
    ['Open Meeting polls', 'poll'],
  ])('%s closes the sheet and asks the panel for %s', async (name, part) => {
    const user = userEvent.setup();
    setEntitlement(GRANT);
    setFlags({ pro: true, sounds: true, agenda_ai: true, polls: true });
    const heard = vi.fn();
    subscribePanelRequests(heard, { watch: true });
    const { onClose } = renderModal();
    await user.click(screen.getByRole('button', { name }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(part);
    expect(peekPanelRequest()).toBe(part);
    expect(trackEvent).toHaveBeenCalledWith('pro_feature_opened', { surface: 'zoom', part, source: 'footer' });
  });

  it('Take the Pro tour closes the sheet and asks for the tour', async () => {
    const user = userEvent.setup();
    setEntitlement(GRANT);
    const { onClose } = renderModal();
    await user.click(screen.getByRole('button', { name: /Take the Pro tour/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(peekPanelRequest()).toBe('pro-tour');
  });

  it('See everything in Pro opens the page in the browser, and says where it is if that fails', async () => {
    const user = userEvent.setup();
    setEntitlement(GRANT);
    // No hand-off (a Worker without the route): the plain page.
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'Not found' }), { status: 404 }));
    openExternalUrl.mockResolvedValueOnce(true).mockResolvedValue(false);
    renderModal();
    await user.click(screen.getByRole('button', { name: /See everything in Pro/ }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(PRO_URL));
    expect(PRO_URL).toBe('https://www.toastmusters.com/pro');
    expect(trackEvent).toHaveBeenCalledWith('pro_page_opened', {
      surface: 'zoom',
      source: 'footer',
      signed_in: false,
      handoff_reason: 'unavailable',
    });
    await user.click(screen.getByRole('button', { name: /See everything in Pro/ }));
    expect(await screen.findByText(/explained at toastmusters.com\/pro/)).toBeInTheDocument();
  });

  it('See everything in Pro opens the page signed in when the Worker hands off', async () => {
    const user = userEvent.setup();
    setEntitlement(GRANT);
    const signedIn = 'https://www.example.test/api/auth/handoff?t=abc&to=%2Fpro';
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ url: signedIn })));
    openExternalUrl.mockResolvedValue(true);
    renderModal();
    await user.click(screen.getByRole('button', { name: /See everything in Pro/ }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(signedIn));
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    const [path, init] = global.fetch.mock.calls[0];
    expect(path).toBe('/api/auth/handoff');
    expect(JSON.parse(init.body)).toEqual({ returnTo: '/pro' });
    expect(init.headers.Authorization).toBe('Bearer session-token');
    expect(trackEvent).toHaveBeenCalledWith('pro_page_opened', {
      surface: 'zoom',
      source: 'footer',
      signed_in: true,
      handoff_reason: null,
    });
  });
});

describe('the Sounds row', () => {
  it('says what the sounds are set to', () => {
    expect(soundsNote({ cues: false, music: false })).toBe('Off: a chime, a voice or break music');
    expect(soundsNote({ cues: true, cueStyle: 'chime', music: false })).toBe('A chime at each card');
    expect(soundsNote({ cues: true, cueStyle: 'voice', music: true })).toBe('A voice at each card, music in breaks');
    expect(soundsNote({ cues: false, music: true })).toBe('Music in breaks');
  });

  it('lists nothing free as Pro: no timing rules on a device that is not signed in', () => {
    render(<ProFeatures onOpen={() => {}} clubName={null} synced={false} />);
    expect(screen.getByText('Your own cards')).toBeInTheDocument();
    expect(screen.queryByText(/Timing rules/)).toBeNull();
    expect(screen.queryByText('Follows you to every computer')).toBeNull();
  });
});
