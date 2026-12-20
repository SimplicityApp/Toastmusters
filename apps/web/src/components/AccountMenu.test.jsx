import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { resetEntitlementForTests, resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { resolveWebIdentity, resetWebIdentityForTests } from '../utils/webIdentity';
import AccountMenu from './AccountMenu';

/**
 * The header's sign-in door, on the landing page and the timer's top bar.
 *
 * Sign-in is never behind a release flag (owner, 2026-12-20): the link waits
 * for the identity only, and a signed-in visitor keeps their account link
 * whatever the flags say.
 */

function stubMe(body, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: status === 200, status, json: async () => body }))
  );
}

const SIGNED_OUT = [{ error: 'Unauthorized' }, 401];
const SIGNED_IN = [{ uid: 'u1', entitlement: { plan: 'free', entitled: false } }];

async function renderMenu(path = '/timer/app') {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AccountMenu />
    </MemoryRouter>
  );
  // Let the identity call land, so what is (or is not) on screen is the answer
  // and not the loading state.
  await act(() => resolveWebIdentity());
  return view;
}

beforeEach(() => {
  resetWebIdentityForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AccountMenu: the pro flag', () => {
  it('offers sign-in as soon as the identity says signed out, before the flags land', async () => {
    stubMe(...SIGNED_OUT);
    await renderMenu();
    expect(screen.getByTestId('sign-in-with-zoom')).toBeInTheDocument();
  });

  it('offers sign-in when the flag is off', async () => {
    stubMe(...SIGNED_OUT);
    setFlags({ pro: false });
    await renderMenu('/club/admin');

    expect(screen.getByTestId('sign-in-with-zoom')).toHaveAttribute('href', '/api/auth/zoom/start?returnTo=%2Fclub%2Fadmin');
    expect(screen.queryByTestId('account-link')).toBeNull();
  });

  it('links sign-in back to the page it was pressed on when the flag is on', async () => {
    stubMe(...SIGNED_OUT);
    setFlags({ pro: true });
    await renderMenu('/timer/app?tab=agenda');

    await waitFor(() =>
      expect(screen.getByTestId('sign-in-with-zoom')).toHaveAttribute(
        'href',
        '/api/auth/zoom/start?returnTo=%2Ftimer%2Fapp%3Ftab%3Dagenda'
      )
    );
  });

  // The session is real, so the way to the account page (and Sign out) stays.
  it('keeps the account link for a signed-in visitor when the flag is off', async () => {
    stubMe(...SIGNED_IN);
    setFlags({ pro: false });
    await renderMenu();

    expect(await screen.findByTestId('account-link')).toBeInTheDocument();
    expect(screen.queryByTestId('sign-in-with-zoom')).toBeNull();
  });
});
