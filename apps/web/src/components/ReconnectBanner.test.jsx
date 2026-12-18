import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { ZOOM_MARKETPLACE_LISTING_URL } from '@toastmaster-timer/shared';
import ReconnectBanner from './ReconnectBanner';
import { trackEvent } from '../utils/posthog';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const INSTALL_URL =
  'https://zoom.us/oauth/authorize?response_type=code&client_id=kgpoX2A6TY2BvdctzK9iw' +
  '&redirect_uri=https://www.timer-dev.simple-tech.app/oauth/redirect';

// Approved on 5 January 2027: the banner runs until 5 May (deadline 5 April,
// plus a month), packages/shared/reconnectCampaign.js.
const CAMPAIGN = Object.freeze({ id: 'scopes-test', approvedOn: '2027-01-05' });

function WhereAmI() {
  const { pathname, search } = useLocation();
  return <p data-testid="location">{`${pathname}${search}`}</p>;
}

const renderAt = (now, campaign = CAMPAIGN) => {
  vi.setSystemTime(now);
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<ReconnectBanner campaign={campaign} />} />
        <Route path="*" element={<WhereAmI />} />
      </Routes>
    </MemoryRouter>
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

  it.each([
    ['before the approval day', Date.UTC(2027, 0, 4, 23, 59)],
    ['once the month after the deadline is over', Date.UTC(2027, 4, 5)],
  ])('shows nothing %s', (_label, now) => {
    const { container } = renderAt(now);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when no campaign is running', () => {
    const { container } = renderAt(Date.UTC(2027, 1, 1), { id: 'scopes-test', approvedOn: null });

    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ['on the approval day', Date.UTC(2027, 0, 5)],
    ['on the deadline', Date.UTC(2027, 3, 5)],
    ['in the month after it', Date.UTC(2027, 4, 4, 23, 59)],
  ])('tells a returning Zoom user how to approve the update %s', (_label, now) => {
    renderAt(now);

    const banner = screen.getByRole('complementary', { name: 'Already use Toastmusters Timer in Zoom?' });
    // Worded so it is true for a first-time visitor too: the site cannot tell
    // who Zoom sent here.
    expect(banner).toHaveTextContent(
      'If Zoom sent you here instead of opening the timer, approve our update once, then go back to your meeting. Your agendas, roles and reports are safe.'
    );
  });

  // Same tab, like the reconnect page: Zoom's approval screen comes back to
  // "You're reconnected".
  it("approves through the build's Zoom install screen, in the same tab, and tracks the click", () => {
    renderAt(Date.UTC(2027, 1, 1));

    const approve = screen.getByRole('link', { name: 'Approve in Zoom' });
    expect(approve).toHaveAttribute('href', INSTALL_URL);
    expect(approve).not.toHaveAttribute('target');

    fireEvent.click(approve);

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

    expect(screen.getByRole('link', { name: 'Approve in Zoom' })).toHaveAttribute('href', ZOOM_MARKETPLACE_LISTING_URL);
  });

  it('explains on the reconnect page, which reports the banner as its source', () => {
    renderAt(Date.UTC(2027, 1, 1));

    fireEvent.click(screen.getByRole('link', { name: 'Why is Zoom asking?' }));

    expect(trackEvent).toHaveBeenCalledWith('cta_clicked', {
      cta: 'reconnect',
      location: 'reconnect_banner',
      page: '/',
      campaign: 'scopes-test',
    });
    expect(screen.getByTestId('location')).toHaveTextContent('/reconnect?source=homepage_banner');
  });
});
