import { render, screen, fireEvent } from '@testing-library/react';
import { ZOOM_MARKETPLACE_LISTING_URL } from '@toastmaster-timer/shared';
import ReconnectBanner from './ReconnectBanner';
import { trackEvent } from '../utils/posthog';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const INSTALL_URL =
  'https://zoom.us/oauth/authorize?response_type=code&client_id=kgpoX2A6TY2BvdctzK9iw' +
  '&redirect_uri=https://www.timer-dev.simple-tech.app/oauth/redirect';

// Approved on 5 January 2027: the note runs until 5 May (deadline 5 April,
// plus a month), packages/shared/reconnectCampaign.js.
const CAMPAIGN = Object.freeze({ id: 'scopes-test', approvedOn: '2027-01-05' });

const renderAt = (now, campaign = CAMPAIGN) => {
  vi.setSystemTime(now);
  return render(
    <ReconnectBanner campaign={campaign}>
      <button>Add to Zoom</button>
    </ReconnectBanner>
  );
};

// jsdom does not navigate; stop an external link's default after React ran.
const stopNavigation = (event) => event.preventDefault();

describe('ReconnectBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('VITE_ZOOM_OAUTH_REDIRECT', INSTALL_URL);
    window.addEventListener('click', stopNavigation);
  });

  afterEach(() => {
    window.removeEventListener('click', stopNavigation);
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const note = () => screen.queryByRole('link', { name: 'Zoom sent you here? We updated the app. Add it to Zoom again' });

  it.each([
    ['before the approval day', Date.UTC(2027, 0, 4, 23, 59)],
    ['once the month after the deadline is over', Date.UTC(2027, 4, 5)],
  ])('leaves the button alone %s', (_label, now) => {
    const { container } = renderAt(now);

    expect(container.innerHTML).toBe('<button>Add to Zoom</button>');
  });

  it('leaves the button alone when no campaign is running', () => {
    const { container } = renderAt(Date.UTC(2027, 1, 1), { id: 'scopes-test', approvedOn: null });

    expect(container.innerHTML).toBe('<button>Add to Zoom</button>');
  });

  it.each([
    ['on the approval day', Date.UTC(2027, 0, 5)],
    ['on the deadline', Date.UTC(2027, 3, 5)],
    ['in the month after it', Date.UTC(2027, 4, 4, 23, 59)],
  ])('stands beside the button %s', (_label, now) => {
    renderAt(now);

    expect(note()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to Zoom' })).toBeInTheDocument();
  });

  // Same tab, like the reconnect page: Zoom's approval screen comes back to
  // "You're reconnected".
  it("approves through the build's Zoom install screen, in the same tab, and tracks the click", () => {
    renderAt(Date.UTC(2027, 1, 1));

    expect(note()).toHaveAttribute('href', INSTALL_URL);
    expect(note()).not.toHaveAttribute('target');

    fireEvent.click(note());

    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('cta_clicked', {
      cta: 'approve_in_zoom',
      location: 'reconnect_banner',
      page: '/',
      campaign: 'scopes-test',
    });
  });

  it('falls back to the Marketplace listing when the build has no install link', () => {
    vi.stubEnv('VITE_ZOOM_OAUTH_REDIRECT', '');
    renderAt(Date.UTC(2027, 1, 1));

    expect(note()).toHaveAttribute('href', ZOOM_MARKETPLACE_LISTING_URL);
  });

  it('keeps its drawing from screen readers', () => {
    const { container } = renderAt(Date.UTC(2027, 1, 1));

    for (const drawing of container.querySelectorAll('svg')) expect(drawing).toHaveAttribute('aria-hidden', 'true');
  });
});
