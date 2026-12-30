import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { resetEntitlementForTests, resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { resetWebIdentityForTests } from '../utils/webIdentity';
import { trackEvent } from '../utils/posthog';
import SignInFailureNotice from '../components/SignInFailureNotice';
import Account from './Account';

function stubMe(body, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      // Both the identity call (?flags=1) and the entitlement re-check.
      if (String(url).split('?')[0] === '/api/me') return { ok: status === 200, status, json: async () => body };
      return { ok: true, status: 200, json: async () => ({}) };
    })
  );
}

beforeEach(() => {
  resetWebIdentityForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Account', () => {
  it('offers Sign in with Zoom when there is no session', async () => {
    stubMe({ error: 'Unauthorized' }, 401);
    setFlags({ pro: true });
    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    const link = await screen.findByTestId('sign-in-with-zoom');
    expect(link).toHaveAttribute('href', '/api/auth/zoom/start?returnTo=%2Faccount');
  });

  it('explains a failed sign-in from the query string', async () => {
    stubMe({ error: 'Unauthorized' }, 401);
    setFlags({ pro: true });
    render(
      <MemoryRouter initialEntries={['/account?signin=failed&reason=denied']}>
        <Account />
      </MemoryRouter>
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('closed the Zoom sign-in');
  });

  // The global strip skips /account, so the inline notice is the only one there
  // and the only one that records being shown.
  it('offers Sign in again on a failure, and the strip stays silent', async () => {
    stubMe({ error: 'Unauthorized' }, 401);
    setFlags({ pro: true });
    trackEvent.mockClear();
    render(
      <MemoryRouter initialEntries={['/account?signin=failed&reason=denied&x=1']}>
        <SignInFailureNotice />
        <Account />
      </MemoryRouter>
    );
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(alert).getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
      'href',
      `/api/auth/zoom/start?returnTo=${encodeURIComponent('/account?x=1')}`
    );
    const shown = trackEvent.mock.calls.filter(([event]) => event === 'signin_failure_shown');
    expect(shown).toEqual([['signin_failure_shown', { reason: 'denied', surface: 'account' }]]);
  });

  it('shows the plan and billing controls for a signed-in Pro user', async () => {
    stubMe({ uid: 'u1', entitlement: { plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: 1_900_000_000_000, source: 'subscription' } });
    // The page seeds the store from /api/me through startWebSession in main.jsx;
    // in isolation, seed it the way the app would.
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: 1_900_000_000_000, source: 'subscription' });
    setFlags({ pro: true });

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Manage billing')).toBeInTheDocument());
    expect(screen.getByText('Sign out')).toBeInTheDocument();
    expect(screen.getByText(/Renews on/)).toBeInTheDocument();
  });

  it.each([
    ['a failed payment', {}, /^Your last payment did not go through\. Pay it under Manage billing by (.+) to keep Pro\./],
    ['a failed payment on a plan set to cancel', { cancelAtPeriodEnd: true }, /^Ends on (.+?)\./],
  ])('gives the date Pro really ends after %s', async (_label, over, line) => {
    const paidUntil = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const entitlement = {
      plan: 'pro', entitled: true, status: 'past_due', currentPeriodEnd: paidUntil, source: 'subscription', ...over,
    };
    stubMe({ uid: 'u1', entitlement });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(entitlement);
    setFlags({ pro: true });

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    const text = (await screen.findByText(line)).textContent;
    expect(text.match(line)[1]).toBe(new Date(paidUntil + 7 * 24 * 60 * 60 * 1000).toLocaleDateString());
    expect(screen.queryByText(/Renews on/)).toBeNull();
    expect(screen.getByText('Manage billing')).toBeInTheDocument();
  });

  it.each([
    ['canceled outright in a period they paid for', { status: 'canceled', days: 20 }, /^Ends on (.+?)\./, 0],
    ['no longer Pro, and still owing', { status: 'past_due', days: -9, owes: true }, /^Your last payment did not go through, so Pro ended on (.+)\. Pay it/, 7],
    ['no longer Pro, and nothing owed', { status: 'canceled', days: -9 }, /^Your previous plan was paid until (.+)\.$/, 0],
    ['in a club that still owes', { status: 'past_due', days: -9 }, /^Your previous plan was paid until (.+)\.$/, 0],
  ])('tells someone who is %s where they stand', async (_label, { status, days, owes }, line, graceDays) => {
    const DAY = 24 * 60 * 60 * 1000;
    const paidUntil = Date.now() + days * DAY;
    const entitled = days > 0;
    const entitlement = { plan: entitled ? 'pro' : 'free', entitled, status, currentPeriodEnd: paidUntil, source: entitled ? 'subscription' : 'none', ...(owes ? { owes } : {}) };
    stubMe({ uid: 'u1', entitlement });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(entitlement);
    setFlags({ pro: true });

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    const text = (await screen.findByText(line)).textContent;
    expect(text.match(line)[1]).toBe(new Date(paidUntil + graceDays * DAY).toLocaleDateString());
    // Someone who owes is sent to the bill, never sold a second plan.
    expect(Boolean(screen.queryByText('Manage billing'))).toBe(entitled || Boolean(owes));
    expect(Boolean(screen.queryByText('Monthly'))).toBe(!entitled && !owes);
  });

  it('offers the two prices to a signed-in free user', async () => {
    stubMe({ uid: 'u1', entitlement: { plan: 'free', entitled: false } });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'free', entitled: false });
    setFlags({ pro: true });

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Monthly')).toBeInTheDocument());
    expect(screen.getByText('Yearly')).toBeInTheDocument();
  });

  // Payment is the one moment the club's name naturally exists, but an empty
  // field must never stand between a treasurer and a purchase.
  it('carries the optional club name into checkout without ever requiring it', async () => {
    const user = userEvent.setup();
    stubMe({ uid: 'u1', entitlement: { plan: 'free', entitled: false } });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'free', entitled: false });
    setFlags({ pro: true });

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Monthly')).toBeInTheDocument());
    await user.click(screen.getByText('Yearly'));
    expect(JSON.parse(fetch.mock.calls.find(([url]) => url === '/api/billing/checkout')[1].body))
      .toEqual({ interval: 'yearly' });

    await user.type(screen.getByLabelText(/your club's name/i), 'Downtown Speakers');
    await user.click(screen.getByText('Monthly'));
    expect(JSON.parse(fetch.mock.calls.filter(([url]) => url === '/api/billing/checkout')[1][1].body))
      .toEqual({ interval: 'monthly', clubName: 'Downtown Speakers' });
  });

  // The launch email links to the site with ?source=; the purchase, maybe days
  // later and pages away, is credited to it.
  it('credits checkout_started to the link that brought the buyer', async () => {
    const user = userEvent.setup();
    const { rememberEntrySource } = await import('../utils/entrySource');
    rememberEntrySource('?source=email_pro_launch');
    stubMe({ uid: 'u1', entitlement: { plan: 'free', entitled: false } });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement({ plan: 'free', entitled: false });
    setFlags({ pro: true });
    trackEvent.mockClear();

    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Monthly')).toBeInTheDocument());
    await user.click(screen.getByText('Monthly'));

    const started = trackEvent.mock.calls.filter(([event]) => event === 'checkout_started');
    expect(started).toEqual([
      ['checkout_started', { source: 'web_account', entry_source: 'email_pro_launch', interval: 'monthly', named_club: false }],
    ]);
  });
});

/**
 * The plan section is every web door into Stripe (the prices, Checkout, and
 * "Manage billing"), so it stays dark until pro is released — and
 * hidden until the flags have landed, so it never appears and then vanishes.
 */
describe('Account: the pro flag, the plan', () => {
  const FREE = { plan: 'free', entitled: false };
  const PRO = { plan: 'pro', entitled: true, status: 'active', currentPeriodEnd: 1_900_000_000_000, source: 'subscription' };

  const renderAccount = () =>
    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );

  it('hides the plan section while the flags are still unknown', async () => {
    stubMe({ uid: 'u1', entitlement: FREE });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(FREE);
    renderAccount();

    // Signed in, so the rest of the page is there; only the plan is held back.
    expect(await screen.findByText('Sign out')).toBeInTheDocument();
    expect(screen.queryByTestId('account-plan')).toBeNull();
    expect(screen.queryByText('Monthly')).toBeNull();
    expect(screen.queryByText('Checking your plan…')).toBeNull();
  });

  it('hides the prices from a free user when the flag is off', async () => {
    stubMe({ uid: 'u1', entitlement: FREE });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(FREE);
    setFlags({ pro: false });
    renderAccount();

    expect(await screen.findByText('Sign out')).toBeInTheDocument();
    expect(screen.queryByTestId('account-plan')).toBeNull();
    expect(screen.queryByText('Monthly')).toBeNull();
    expect(screen.queryByText('Yearly')).toBeNull();
  });

  it('hides Manage billing from a subscriber when the flag is off', async () => {
    stubMe({ uid: 'u1', entitlement: PRO });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(PRO);
    setFlags({ pro: false });
    renderAccount();

    expect(await screen.findByText('Sign out')).toBeInTheDocument();
    expect(screen.queryByTestId('account-plan')).toBeNull();
    expect(screen.queryByText('Manage billing')).toBeNull();
  });

  it('shows the plan section once the flag is on', async () => {
    stubMe({ uid: 'u1', entitlement: FREE });
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    setEntitlement(FREE);
    setFlags({ pro: true });
    renderAccount();

    expect(await screen.findByTestId('account-plan')).toBeInTheDocument();
    expect(screen.getByText('Monthly')).toBeInTheDocument();
  });
});

/**
 * The signed-out card is one pitch for one door, so it stays dark until
 * pro is released — and hidden until the flags have landed. A signed-in
 * visitor keeps Sign out whatever the flag says.
 */
describe('Account: the pro flag, signing in', () => {
  const renderAccount = () =>
    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );

  // Sign-in is never behind a release flag (owner, 2026-12-20): the flags are
  // asked for an account only once it has signed in.
  it('offers Sign in with Zoom while the flags are still unknown', async () => {
    stubMe({ error: 'Unauthorized' }, 401);
    renderAccount();

    expect(await screen.findByTestId('sign-in-with-zoom')).toHaveAttribute('href', '/api/auth/zoom/start?returnTo=%2Faccount');
  });

  it('offers Sign in with Zoom when the flag is off, without promising a plan', async () => {
    stubMe({ uid: null, flags: { pro: false } });
    setFlags({ pro: false });
    renderAccount();

    expect(await screen.findByTestId('sign-in-with-zoom')).toHaveAttribute('href', '/api/auth/zoom/start?returnTo=%2Faccount');
    expect(screen.getByTestId('account-sign-in')).toHaveTextContent('Sign in with the Zoom account you use for the timer.');
    expect(screen.getByTestId('account-sign-in')).not.toHaveTextContent(/your plan/);
    expect(screen.queryByTestId('account-plan')).toBeNull();
  });

  it('offers Sign in with Zoom once the flag is on', async () => {
    stubMe({ uid: null, flags: { pro: true } });
    setFlags({ pro: true });
    renderAccount();

    expect(await screen.findByTestId('sign-in-with-zoom')).toHaveAttribute('href', '/api/auth/zoom/start?returnTo=%2Faccount');
  });

  it('still lets a signed-in visitor sign out when the flag is off', async () => {
    stubMe({ uid: 'u1', entitlement: { plan: 'free', entitled: false } });
    setFlags({ pro: false });
    renderAccount();

    expect(await screen.findByText('Sign out')).toBeInTheDocument();
    expect(screen.queryByTestId('sign-in-with-zoom')).toBeNull();
  });
});

/**
 * Setting up the club a subscription pays for.
 *
 * The state that made this necessary: a subscriber from before the club bundle
 * has Pro and no club, so the page showed them their plan and a code field for
 * a club they do not belong to — and no way to make one.
 */
describe('Account: setting up a club', () => {
  const SUBSCRIBER = { plan: 'pro', entitled: true, status: 'active', source: 'subscription' };

  /**
   * A signed-in subscriber, plus whatever this test wants to answer.
   *
   * /api/me has to keep answering: the page re-asks it on mount, and an answer
   * without an entitlement drops the store back to free — which renders the
   * upsell instead of the card under test.
   */
  const asSubscriber = async (routes = {}) => {
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const path = String(url);
        if (routes[path]) return routes[path];
        if (path.split('?')[0] === '/api/me') return { ok: true, status: 200, json: async () => ({ uid: 'u1', entitlement: SUBSCRIBER }) };
        return { ok: true, status: 200, json: async () => ({}) };
      })
    );
    setEntitlement(SUBSCRIBER);
  };

  const renderAccount = () =>
    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );

  beforeEach(async () => {
    const { resetClubForTests } = await import('@toastmaster-timer/shared');
    resetClubForTests();
    localStorage.clear();
    // The plan section these cases read and the setup card are both behind pro.
    setFlags({ pro: true });
  });

  it('offers the card to a subscriber with no club', async () => {
    await asSubscriber();
    renderAccount();
    expect(await screen.findByRole('button', { name: /set up my club/i })).toBeInTheDocument();
  });

  it('stays hidden from a free user', async () => {
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    stubMe({ uid: 'u1', entitlement: { plan: 'free', entitled: false } });
    setEntitlement({ plan: 'free', entitled: false });
    renderAccount();

    await waitFor(() => expect(screen.getByText('Monthly')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /set up my club/i })).toBeNull();
  });

  // A comp grant is operator-minted, and so is the club that goes with it.
  it('stays hidden from a comp grant', async () => {
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    const entitlement = { plan: 'pro', entitled: true, status: 'granted', source: 'grant' };
    stubMe({ uid: 'u1', entitlement });
    setEntitlement(entitlement);
    renderAccount();

    await waitFor(() => expect(screen.getByText(/Complimentary access/)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /set up my club/i })).toBeNull();
  });

  it('creates the club and hands over the code and the invite link', async () => {
    const user = userEvent.setup();
    await asSubscriber({
      '/api/club/create': {
        ok: true,
        status: 200,
        json: async () => ({
          uid: 'u-1',
          created: true,
          code: 'DTSP-7K2QM9',
          shareUrl: 'https://www.example.test/pro/DTSP-7K2QM9',
          ver: 1,
          club: { id: 'club-1', name: 'Downtown Speakers' },
          role: 'admin',
          plan: 'pro',
          entitled: true,
          source: 'subscription',
        }),
      },
    });
    renderAccount();

    await user.click(await screen.findByRole('button', { name: /set up my club/i }));

    expect(await screen.findByDisplayValue('DTSP-7K2QM9')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://www.example.test/pro/DTSP-7K2QM9')).toBeInTheDocument();
  });

  it('names a refusal rather than failing quietly', async () => {
    const user = userEvent.setup();
    await asSubscriber({
      '/api/club/create': { ok: false, status: 403, json: async () => ({ error: 'not_a_subscriber' }) },
    });
    renderAccount();

    await user.click(await screen.findByRole('button', { name: /set up my club/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/person who pays for the plan/i);
  });
});

/**
 * The `pro` release flag. Setting up a club and typing a code are the doors
 * into one, and the Worker refuses both while pro is dark. A browser already
 * in a club keeps it, and can always leave.
 */
describe('Account: the pro flag, the ways into a club', () => {
  const SUBSCRIBER = { plan: 'pro', entitled: true, status: 'active', source: 'subscription' };

  const renderAccount = () =>
    render(
      <MemoryRouter initialEntries={['/account']}>
        <Account />
      </MemoryRouter>
    );

  const asSubscriber = async () => {
    const { setEntitlement } = await import('@toastmaster-timer/shared');
    stubMe({ uid: 'u1', entitlement: SUBSCRIBER });
    setEntitlement(SUBSCRIBER);
  };

  const codeField = () => screen.queryByLabelText(/already on pro through your club/i);
  const setupButton = () => screen.queryByRole('button', { name: /set up my club/i });

  beforeEach(async () => {
    const { resetClubForTests } = await import('@toastmaster-timer/shared');
    localStorage.clear();
    resetClubForTests();
  });

  it('offers the code field and the setup card once pro is on', async () => {
    await asSubscriber();
    setFlags({ pro: true });
    renderAccount();

    expect(await screen.findByRole('button', { name: /set up my club/i })).toBeInTheDocument();
    expect(codeField()).toBeInTheDocument();
  });

  it.each([
    ['the flags are still unknown', () => {}],
    ['pro is off', () => setFlags({ pro: false })],
  ])('shows no club section at all while %s', async (_, seed) => {
    await asSubscriber();
    seed();
    renderAccount();

    await waitFor(() => expect(screen.getByText('Sign out')).toBeInTheDocument());
    expect(screen.queryByTestId('account-club')).toBeNull();
    expect(codeField()).toBeNull();
    expect(setupButton()).toBeNull();
  });

  it('still shows an account already in a club its club, and lets it leave', async () => {
    const { CLUB_STORAGE_KEY, initClubFromCache } = await import('@toastmaster-timer/shared');
    localStorage.setItem(
      CLUB_STORAGE_KEY,
      JSON.stringify({
        uid: 'u-1',
        lastRefreshAt: Date.now(),
        ver: 1,
        club: { id: 'club-1', name: 'Downtown Speakers' },
        kit: null,
        presets: null,
        badge: null,
        timezone: null,
        role: 'admin',
        code: 'DTSP-7K2QM9',
        shareUrl: 'https://www.example.test/pro/DTSP-7K2QM9',
        plan: 'pro',
        entitled: true,
        status: 'active',
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        source: 'club',
      })
    );
    initClubFromCache();
    stubMe({ error: 'Unauthorized' }, 401);
    setFlags({ pro: false });
    renderAccount();

    expect(await screen.findByText("You're on Pro through Downtown Speakers.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^leave downtown speakers/i })).toBeInTheDocument();
    // The code is a door for somebody else, and that door is shut.
    expect(screen.queryByDisplayValue('DTSP-7K2QM9')).toBeNull();
  });
});
