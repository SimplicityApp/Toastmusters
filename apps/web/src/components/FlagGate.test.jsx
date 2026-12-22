import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { resetClubForTests, resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { resetWebIdentityForTests } from '../utils/webIdentity';
import ProActivate from '../pages/ProActivate';
import FlagGate from './FlagGate';

/**
 * A page behind FlagGate, as App.jsx wires it. ProActivate is the example
 * because mounting it has a side effect, activating the code in the URL, so
 * "nothing ran" is something a test can see: the page does nothing until the
 * flags land. While pro is off it asks a signed-out visitor to sign in, and is
 * the not-found view for a signed-in one.
 */

const CLUB = {
  uid: 'u-1',
  ver: 1,
  club: { id: 'club-1', name: 'Downtown Speakers' },
  kit: null,
  presets: null,
  badge: null,
  timezone: null,
  role: null,
  plan: 'pro',
  entitled: true,
  status: 'active',
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  source: 'club',
};

/** The identity call answers "signed in" (or not); activation answers with the club. */
function stubApi({ signedIn = true } = {}) {
  const fetchMock = vi.fn(async (url) => {
    const path = String(url).split('?')[0];
    if (path === '/api/club/activate') return { ok: true, status: 200, json: async () => CLUB };
    if (path === '/api/me') {
      return signedIn
        ? { ok: true, status: 200, json: async () => ({ uid: 'u-1', entitlement: null }) }
        : { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => fetchMock.mock.calls.filter(([url]) => String(url) === '/api/club/activate');
}

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pro/:code" element={<FlagGate flag="pro" fallback={<p>Waiting for flags</p>}><ProActivate /></FlagGate>} />
      </Routes>
    </MemoryRouter>
  );

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  resetWebIdentityForTests();
  resetClubForTests();
  resetFlagsForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FlagGate', () => {
  it('activates the code from the link once pro is on', async () => {
    setFlags({ pro: true });
    const activations = stubApi();
    renderAt('/pro/DTSP-7K2QM9');

    expect(await screen.findByText(/You're on Pro through Downtown Speakers/)).toBeInTheDocument();
    expect(activations()).toHaveLength(1);
    expect(JSON.parse(activations()[0][1].body)).toEqual({ code: 'DTSP-7K2QM9' });
  });

  it('shows the fallback and activates nothing while the flags are still unknown, then activates once they land', async () => {
    const activations = stubApi();
    renderAt('/pro/DTSP-7K2QM9');

    expect(screen.getByText('Waiting for flags')).toBeInTheDocument();
    await settle();
    expect(activations()).toHaveLength(0);

    act(() => { setFlags({ pro: true }); });
    expect(await screen.findByText(/You're on Pro through Downtown Speakers/)).toBeInTheDocument();
    expect(activations()).toHaveLength(1);
  });

  it('is the not-found view for a signed-in visitor when pro is off, and activates nothing', async () => {
    setFlags({ pro: false });
    const activations = stubApi();
    renderAt('/pro/DTSP-7K2QM9');

    expect(await screen.findByTestId('not-found')).toHaveTextContent('Page not found');
    expect(screen.queryByTestId('sign-in-to-open')).toBeNull();
    expect(screen.queryByText(/That code didn't work/)).toBeNull();
    await settle();
    expect(activations()).toHaveLength(0);
  });

  // The flag was asked about "nobody in particular"; a rollout to this
  // person's account only shows once they sign in (launch day, 2026-12-20).
  it('asks a signed-out visitor to sign in when pro is off, back to the same address, and activates nothing', async () => {
    setFlags({ pro: false });
    const activations = stubApi({ signedIn: false });
    renderAt('/pro/DTSP-7K2QM9?via=zoom');

    const view = await screen.findByTestId('sign-in-to-open');
    expect(view).toHaveTextContent('Sign in to open this page');
    expect(screen.getByTestId('sign-in-with-zoom')).toHaveAttribute(
      'href',
      `/api/auth/zoom/start?returnTo=${encodeURIComponent('/pro/DTSP-7K2QM9?via=zoom')}`
    );
    expect(screen.queryByTestId('not-found')).toBeNull();
    await settle();
    expect(activations()).toHaveLength(0);
  });

  it('shows the fallback, not a guess, until it knows whether the visitor is signed in', async () => {
    setFlags({ pro: false });
    let answer;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { answer = resolve; })));
    renderAt('/pro/DTSP-7K2QM9');

    expect(screen.getByText('Waiting for flags')).toBeInTheDocument();
    expect(screen.queryByTestId('not-found')).toBeNull();
    expect(screen.queryByTestId('sign-in-to-open')).toBeNull();
    await act(async () => answer({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) }));
    expect(await screen.findByTestId('sign-in-to-open')).toBeInTheDocument();
  });
});
