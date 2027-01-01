import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Landing from './Landing';
import { TOOLS, toolHref } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import clubs from '../data/clubs.json';

const TEST_ZOOM_URL = 'https://zoom.us/oauth/authorize?test=true';

// Stands in for the real player, which would load YouTube's script. Its presence in the DOM is
// what "YouTube has loaded" means in these tests.
vi.mock('../components/YouTubePlayer', () => ({
  default: ({ videoId, autoplay }) => <div data-testid="youtube" data-video-id={videoId} data-autoplay={String(autoplay)} />,
}));

beforeEach(() => {
  vi.clearAllMocks();
  import.meta.env.VITE_ZOOM_OAUTH_REDIRECT = TEST_ZOOM_URL;
  // The usage strip fetches /api/stats on mount; default to "endpoint down"
  // so tests exercise the baked fallback unless they stub a response.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Landing', () => {
  it('every "Add to Zoom" button links to the VITE_ZOOM_OAUTH_REDIRECT env var', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    // The header, the hero and the closing band each carry one; they must all
    // point at the same OAuth URL.
    const links = screen.getAllByRole('link', { name: /add to zoom/i });
    expect(links.length).toBeGreaterThanOrEqual(2);
    links.forEach((link) => expect(link).toHaveAttribute('href', TEST_ZOOM_URL));
  });

  // The hero's "Already use the Zoom app?" line leads to the reconnect page,
  // which now holds "Open in Zoom" (Reconnect.test.jsx).
  it('"Already use the Zoom app? Reconnect it" opens the reconnect page and is tracked', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/reconnect" element={<p>reconnect page</p>} />
        </Routes>
      </MemoryRouter>
    );

    const link = screen.getByRole('link', { name: 'Reconnect it' });
    // The source tells the reconnect page's analytics which door this was (#246).
    expect(link).toHaveAttribute('href', '/reconnect?source=homepage_link');
    expect(link).not.toHaveAttribute('target');
    expect(screen.queryByRole('link', { name: 'Open in Zoom' })).not.toBeInTheDocument();

    fireEvent.click(link);

    expect(trackEvent).toHaveBeenCalledWith('cta_clicked', { cta: 'reconnect', location: 'hero', page: '/' });
    expect(screen.getByText('reconnect page')).toBeInTheDocument();
  });

  // The December 2026 campaign (packages/shared/reconnectCampaign.js) runs from
  // 2026-12-20 until 2027-04-19; ReconnectBanner.test.jsx covers its copy and links.
  describe('the reconnect note', () => {
    afterEach(() => vi.useRealTimers());

    const renderOn = (ms) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(ms);
      render(
        <MemoryRouter>
          <Landing />
        </MemoryRouter>
      );
    };

    it('shows while the scope-update campaign runs', () => {
      renderOn(Date.UTC(2027, 0, 10));

      const note = screen.getByRole('link', { name: 'Zoom sent you here? We updated the app. Add it to Zoom again' });
      // It points at the hero's button, so it goes where the button goes.
      const [, hero] = screen.getAllByRole('link', { name: 'Add to Zoom' });
      expect(note).toHaveAttribute('href', hero.getAttribute('href'));
      expect(note.parentElement).toContainElement(hero);
    });

    it('is gone once the campaign is over', () => {
      renderOn(Date.UTC(2027, 4, 1));

      expect(screen.queryByRole('link', { name: /Zoom sent you here/ })).not.toBeInTheDocument();
      expect(screen.getAllByRole('link', { name: 'Add to Zoom' }).length).toBeGreaterThan(1);
    });
  });

  // ClubsSection.test.jsx covers the section; here, that the page has it and no
  // longer has the strip it replaced (#295).
  it('lists every club once, with no placeholder club', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    const section = screen.getByRole('region', { name: 'Clubs around the world' });
    for (const { name } of clubs) {
      expect(screen.getAllByText(name)).toHaveLength(1);
      expect(within(section).getByText(name)).toBeInTheDocument();
    }
    expect(screen.queryByText('Your Club Here')).not.toBeInTheDocument();
    expect(screen.queryByText(/trusted by/i)).not.toBeInTheDocument();
  });

  it('shows the baked usage numbers in the hero when /api/stats is unreachable', async () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    // 520 users -> "500+", 55 countries exact, 1405 speeches -> "1,400+",
    // 416804 seconds of app sessions -> 115 hours -> "110+".
    expect(await screen.findByText('500+')).toBeInTheDocument();
    expect(screen.getByText('55')).toBeInTheDocument();
    expect(screen.getByText('1,400+')).toBeInTheDocument();
    expect(screen.getByText('110+')).toBeInTheDocument();
    expect(screen.getByText('speeches timed')).toBeInTheDocument();
    expect(screen.getByText('hours using the app')).toBeInTheDocument();
  });

  it('swaps in live numbers once /api/stats answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              timerUsers: 730,
              countries: 61,
              speechesTimed: 2210,
              appSeconds: 1080000, // 300 hours
            }),
        })
      )
    );

    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    expect(await screen.findByText('700+')).toBeInTheDocument();
    expect(screen.getByText('61')).toBeInTheDocument();
    expect(screen.getByText('2,200+')).toBeInTheDocument();
    expect(screen.getByText('300+')).toBeInTheDocument();
  });

  it('introduces John C. as Founding Ambassador', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    expect(screen.getByRole('heading', { name: 'John C.' })).toBeInTheDocument();
    expect(screen.getByText('Toastmasters Area Director')).toBeInTheDocument();
    expect(screen.getByText(/California to EMEA to Southeast Asia/)).toBeInTheDocument();
    expect(screen.getByText(/fun, low-stress way to participate/)).toBeInTheDocument();
  });

  // The role section links the role guides from its body, not only the footer,
  // so "Toastmasters timer" reads as one topic across the role and the tool.
  it('links the timer role guides from the Timer role section', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    const section = document.getElementById('timer-role');
    expect(within(section).getByRole('link', { name: 'Toastmasters Timer role guide' })).toHaveAttribute('href', '/toastmasters-timer-role-guide');
    expect(within(section).getByRole('link', { name: 'Timer script' })).toHaveAttribute('href', '/toastmasters-timer-script');
    expect(within(section).getByRole('link', { name: 'Toastmasters timing chart' })).toHaveAttribute('href', '/toastmasters-timing-chart');
    expect(within(section).getByRole('link', { name: 'speech type' })).toHaveAttribute('href', '/toastmasters-speech-types-and-timing');
  });
});

describe('Landing demo placement', () => {
  const renderLanding = () =>
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

  it('opens on a silent looping clip of a real run, ahead of the clubs strip', () => {
    renderLanding();

    const clip = document.querySelector('video[src="/video/hero-loop.mp4"]');
    expect(clip).not.toBeNull();
    expect(clip.muted).toBe(true);
    expect(clip.loop).toBe(true);
    expect(clip).toHaveAttribute('autoplay');
    expect(clip).toHaveAttribute('playsinline');
    expect(clip).toHaveAttribute('poster', '/video/hero-loop-poster.jpg');
    const clubs = screen.getByRole('region', { name: 'Clubs around the world' });
    expect(clip.compareDocumentPosition(clubs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the poster instead of the clip when the visitor prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }));
    renderLanding();

    expect(document.querySelector('video[src="/video/hero-loop.mp4"]')).toBeNull();
    expect(document.querySelector('img[src="/video/hero-loop-poster.jpg"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Watch the 2-minute demo' })).toBeInTheDocument();
  });

  it('loads nothing from YouTube until someone asks to watch the demo', () => {
    renderLanding();

    expect(screen.queryByRole('dialog', { name: /best toastmasters timer tool in zoom/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('youtube')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'See it running' })).not.toBeInTheDocument();
    expect(document.getElementById('demos')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Demos' })).not.toBeInTheDocument();
  });

  it.each([
    ['the pill on the video', 'Watch the 2-minute demo'],
    ['the quiet link in the hero', 'Watch the demo'],
  ])('opens the demo popup, and only then loads the player, from %s', (_where, name) => {
    renderLanding();

    fireEvent.click(screen.getByRole('button', { name }));

    const dialog = screen.getByRole('dialog', { name: /best toastmasters timer tool in zoom/i });
    const player = within(dialog).getByTestId('youtube');
    expect(player).toHaveAttribute('data-video-id', 'D_9bbL9eSJY');
    expect(player).toHaveAttribute('data-autoplay', 'true');
    expect(within(dialog).getByRole('link', { name: 'Add to Zoom' })).toHaveAttribute('href', TEST_ZOOM_URL);
  });

  it('closes the popup with Escape, unloading the player and handing focus back to the button', () => {
    renderLanding();
    const pill = screen.getByRole('button', { name: 'Watch the 2-minute demo' });
    pill.focus();

    fireEvent.click(pill);
    expect(screen.getByRole('button', { name: 'Close the demo' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: /best toastmasters timer tool in zoom/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('youtube')).not.toBeInTheDocument();
    expect(pill).toHaveFocus();
  });

  it('teases the first three tutorials after the how-to steps, linking into /tutorials', () => {
    renderLanding();

    const section = document.getElementById('tutorials');
    expect(screen.getByRole('heading', { name: 'Short tutorials' }).closest('section')).toBe(section);
    expect(document.getElementById('how-to-zoom').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const cards = within(section).getAllByRole('link').filter((a) => a.getAttribute('href').startsWith('/tutorials#'));
    expect(cards.map((a) => a.getAttribute('href'))).toEqual(['/tutorials#first-speech', '/tutorials#display-modes', '/tutorials#agenda']);
    expect(within(section).getByRole('link', { name: /watch all 5 tutorials/i })).toHaveAttribute('href', '/tutorials');
    expect(within(section).getByRole('link', { name: /quick demo: using in zoom/i })).toHaveAttribute('href', '/toastmasters-timer-zoom-demo');
  });

  it('previews each tutorial card as a muted loop that downloads nothing until someone points at it', () => {
    renderLanding();

    const section = document.getElementById('tutorials');
    const previews = [...section.querySelectorAll('video')];
    expect(previews).toHaveLength(3);
    previews.forEach((v) => {
      expect(v.getAttribute('src')).toMatch(/^\/video\/tutorials\/[a-z-]+\.mp4$/);
      expect(v).toHaveAttribute('preload', 'none');
      expect(v.muted).toBe(true);
      expect(v.loop).toBe(true);
      expect(v).not.toHaveAttribute('autoplay');
      expect(v).toHaveAttribute('poster');
    });
  });

  it('no longer plays the quick in-Zoom clip on the home page', () => {
    renderLanding();

    expect(screen.queryByLabelText(/demo video showing toastmasters timer/i)).not.toBeInTheDocument();
    expect(document.getElementById('more-videos')).toBeNull();
  });

  it('adds Video Tutorials to the header nav and the footer', () => {
    renderLanding();

    const nav = screen.getByRole('navigation', { name: /page sections/i });
    expect(within(nav).getByRole('link', { name: 'Video Tutorials' })).toHaveAttribute('href', '/tutorials');
    const footerLink = screen.getAllByRole('link', { name: 'Video Tutorials' }).find((a) => a.closest('footer'));
    expect(footerLink).toHaveAttribute('href', '/tutorials');
  });
});

describe('Landing footer tools', () => {
  it('links to every other tool in the suite', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    for (const tool of TOOLS.filter((entry) => entry.slug !== 'timer')) {
      expect(screen.getByRole('link', { name: tool.name })).toHaveAttribute('href', toolHref(tool, 'timer'));
    }
    expect(screen.getByText(/Toastmusters Timer \(this site\)/)).toBeInTheDocument();
  });

  it('links to Speaker Passport as a visit from the timer', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    const link = screen.getByRole('link', { name: 'Speaker Passport' });
    expect(link.closest('footer')).not.toBeNull();
    expect(link).toHaveAttribute('href', 'https://passport.toastmusters.com/?from=timer');
  });
});

// #160: a low-key thank-you link beside Pro. It unlocks nothing.
describe('Landing footer "Buy me a coffee"', () => {
  const PATRON_URL = 'https://buymeacoffee.com/shuhao';
  const coffeeLink = () =>
    screen.getAllByRole('link', { name: 'Buy me a coffee' }).find((a) => a.closest('footer'));

  it('links to the Buy Me a Coffee page in a new tab', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    const link = coffeeLink();
    expect(link).toBeDefined();
    expect(link).toHaveAttribute('href', PATRON_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('records the click as a patron call to action from the footer', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );

    fireEvent.click(coffeeLink());

    expect(trackEvent).toHaveBeenCalledWith('cta_clicked', { cta: 'patron', location: 'footer', page: '/' });
  });
});
