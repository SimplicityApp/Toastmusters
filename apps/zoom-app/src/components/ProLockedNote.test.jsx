import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { resetEntitlementForTests, resetFlagsForTests, setEntitlement, setFlags } from '@toastmaster-timer/shared';
import ProLockedNote from './ProLockedNote';

vi.mock('./UpgradeModal', () => ({ default: () => <div role="dialog" aria-label="Toastmasters Timer Pro" /> }));

beforeEach(() => {
  resetFlagsForTests();
  resetEntitlementForTests();
});

const note = () => screen.queryByTestId('locked');

describe('ProLockedNote', () => {
  it('shows a free plan the feature, a lock and See Pro, once Pro is on sale', async () => {
    setFlags({ pro: true });
    setEntitlement({ plan: 'free' });
    render(<ProLockedNote source="test" testId="locked">The club&apos;s archive</ProLockedNote>);
    expect(note()).toHaveTextContent("The club's archive");
    expect(note()).toHaveAttribute('data-locked', 'true');
    screen.getByRole('button', { name: 'See Pro' }).click();
    expect(await screen.findByRole('dialog', { name: 'Toastmasters Timer Pro' })).toBeInTheDocument();
  });

  it.each([
    ['Pro', () => { setFlags({ pro: true }); setEntitlement({ plan: 'pro', entitled: true }); }],
    ['pro dark', () => { setFlags({ pro: false }); setEntitlement({ plan: 'free' }); }],
    ['the plan unknown', () => setFlags({ pro: true })],
    ['the flags unknown', () => setEntitlement({ plan: 'free' })],
  ])('renders nothing for %s', (_, seed) => {
    seed();
    render(<ProLockedNote source="test" testId="locked">x</ProLockedNote>);
    expect(note()).toBeNull();
  });
});
