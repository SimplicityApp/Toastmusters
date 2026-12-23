import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ClubsSection from './ClubsSection';
import clubs from '../data/clubs.json';
import { trackEvent } from '../utils/posthog';

// The real globe needs a canvas; e2e/web.club-globe.spec.js covers it in a browser.
const globe = vi.hoisted(() => ({ props: null }));
vi.mock('./clubGlobe/ClubGlobe', () => ({
  default: (props) => {
    globe.props = props;
    return <div data-testid="globe" />;
  },
}));

let watchers;
/** Tell every observer the section is this much on screen (0 to 1), or only the loader that it is near. */
const scrollTo = (ratio) => act(async () => {
  watchers.filter((w) => w.live && !w.options?.rootMargin).forEach((w) => w.callback([{ isIntersecting: ratio > 0, intersectionRatio: ratio }]));
});
const comeNear = () => act(async () => {
  watchers.filter((w) => w.live && w.options?.rootMargin).forEach((w) => w.callback([{ isIntersecting: true, intersectionRatio: 0 }]));
});
const list = () => screen.getByText(/See all \d+ clubs as a list/).closest('details');
const events = (name) => trackEvent.mock.calls.filter(([event]) => event === name).map(([, props]) => props);

beforeEach(() => {
  vi.clearAllMocks();
  globe.props = null;
  watchers = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback, options) { Object.assign(this, { callback, options, live: true }); watchers.push(this); }
    observe() {}
    disconnect() { this.live = false; }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const prefersLessMotion = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));

describe('the list of clubs', () => {
  it('names every club with its city, country, district, area and number', () => {
    render(<ClubsSection />);
    const items = within(list()).getAllByRole('listitem', { hidden: true });
    expect(items).toHaveLength(clubs.length);
    for (const club of clubs) {
      const item = items.find(({ textContent }) => textContent.startsWith(club.name));
      expect(item).toHaveTextContent(`${club.city}, ${club.country}District ${club.district} · Area ${club.division}${club.area} · Club ${club.number}`);
    }
  });

  it('does not claim to be every club, or that they endorse the app', () => {
    render(<ClubsSection />);
    const section = screen.getByRole('region', { name: 'Clubs around the world' });
    expect(section).toHaveTextContent(`${clubs.length} clubs in ${new Set(clubs.map((c) => c.country)).size} countries whose members use Toastmusters Timer or have signed up for it`);
    expect(section).toHaveTextContent('There are more we haven\'t heard from');
    expect(section).not.toHaveTextContent(/trusted|endorse|official/i);
  });

  it('is shut beside the globe, and open when it is all there is to read', async () => {
    const { unmount } = render(<ClubsSection />);
    expect(list()).not.toHaveAttribute('open');
    unmount();

    prefersLessMotion();
    render(<ClubsSection />);
    expect(list()).toHaveAttribute('open');
  });
});

describe('the globe', () => {
  it('loads only when the section comes near', async () => {
    render(<ClubsSection />);
    expect(screen.queryByTestId('globe')).not.toBeInTheDocument();
    await comeNear();
    expect(await screen.findByTestId('globe')).toBeInTheDocument();
    expect(globe.props.clubs).toHaveLength(clubs.length);
    expect(globe.props).toMatchObject({ held: false, still: false });
  });

  it('gives way to the open list when the browser cannot draw it', async () => {
    render(<ClubsSection />);
    await comeNear();
    await act(async () => globe.props.onFail());
    expect(screen.queryByTestId('globe')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /the globe/ })).not.toBeInTheDocument();
    expect(list()).toHaveAttribute('open');
  });

  it('is never tried in a browser without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<ClubsSection />);
    expect(screen.queryByTestId('globe')).not.toBeInTheDocument();
    expect(list()).toHaveAttribute('open');
  });

  it('pauses and turns again from its button', async () => {
    const user = userEvent.setup();
    render(<ClubsSection />);
    await comeNear();
    await user.click(screen.getByRole('button', { name: 'Pause the globe' }));
    expect(globe.props.held).toBe(true);
    // The button still has the focus, which must not keep the globe held.
    await user.click(screen.getByRole('button', { name: 'Turn the globe' }));
    expect(globe.props.held).toBe(false);
  });

  it('stays still, with no pause button, for a visitor who asked for less motion', async () => {
    prefersLessMotion();
    render(<ClubsSection />);
    await comeNear();
    expect(globe.props.still).toBe(true);
    expect(screen.queryByRole('button', { name: /the globe/ })).not.toBeInTheDocument();
  });
});

describe('analytics', () => {
  const [one] = clubs;
  const other = clubs.find((club) => club.country !== one.country);

  it('counts a view once, when enough of the section is on screen', async () => {
    render(<ClubsSection />);
    await scrollTo(0.1);
    expect(events('club_globe_viewed')).toEqual([]);
    await scrollTo(0.6);
    await scrollTo(0);
    await scrollTo(0.6);
    expect(events('club_globe_viewed')).toEqual([{ clubs: clubs.length }]);
  });

  it('counts each kind of interaction once', async () => {
    render(<ClubsSection />);
    await comeNear();
    act(() => { globe.props.onInteract('drag'); globe.props.onInteract('drag'); globe.props.onInteract('cluster_expand'); });
    fireEvent.click(screen.getByText(/See all \d+ clubs as a list/));
    expect(events('club_globe_interacted')).toEqual([{ action: 'drag' }, { action: 'cluster_expand' }, { action: 'list_open' }]);
  });

  it('reports the clubs the globe named together, once each, when the visitor moves on', async () => {
    render(<ClubsSection />);
    await comeNear();
    act(() => { globe.props.onShown([one]); globe.props.onShown([other]); globe.props.onShown([one]); });
    expect(events('club_globe_labels_shown')).toEqual([]);
    await scrollTo(0);
    act(() => globe.props.onShown([one]));
    await scrollTo(0);
    expect(events('club_globe_labels_shown')).toEqual([{ clubs: [one.name, other.name], countries: [one.country, other.country], count: 2 }]);
  });

  it.each([
    ['the tab is hidden', () => { vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')); }],
    ['the page is left', () => window.dispatchEvent(new Event('pagehide'))],
  ])('sends them at once, in a request that outlives the page, when %s', async (_, leave) => {
    render(<ClubsSection />);
    await comeNear();
    act(() => globe.props.onShown([one]));
    leave();
    expect(trackEvent).toHaveBeenCalledWith('club_globe_labels_shown', expect.objectContaining({ count: 1 }), { transport: 'sendBeacon', send_instantly: true });
  });

  it('tracks the link for clubs, which writes to us and asks for permission', () => {
    render(<ClubsSection />);
    const link = screen.getByRole('link', { name: 'Add, correct or remove your club' });
    const url = new URL(link.href);
    expect(url.protocol + url.pathname).toBe('mailto:hello@toastmusters.com');
    expect(url.searchParams.get('body')).toContain('You may show my club\'s name, city and country, and its district, area and club number');
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(events('cta_clicked')).toEqual([{ cta: 'suggest_club', location: 'clubs', page: '/' }]);
  });
});
