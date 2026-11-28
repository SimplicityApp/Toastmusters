import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Footer from './Footer';
import { ToastProvider } from '../context/ToastContext';
import { openExternalUrl } from '../utils/zoomSdk';
import { trackEvent } from '../utils/posthog';
import {
  PRO_LAUNCH_BADGE_DAYS,
  PRO_LAUNCH_PROMPT,
  REVIEW_PROMPT,
  ZOOM_MARKETPLACE_REVIEW_URL,
  loadPromptState,
  markPromptAnswered,
  markPromptShown,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

function renderFooter() {
  return render(
    <ToastProvider>
      <Footer />
    </ToastProvider>
  );
}

const upgradeButton = () => screen.queryByRole('button', { name: /upgrade to pro/i });
const proButton = () => screen.queryByRole('button', { name: /manage your pro plan/i });
// The locked slot before the launch. Its visible label is "Pro coming soon" (#160).
const PRO_SOON = /pro.*coming soon/i;
const proSoonButton = () => screen.queryByRole('button', { name: PRO_SOON });

// What each footer column shows, left to right, without screen-reader-only text
// (the "New" that goes with the launch dot).
function columnLabels() {
  return within(screen.getByRole('contentinfo'))
    .getAllByRole('button')
    .map((button) => {
      const copy = button.cloneNode(true);
      copy.querySelectorAll('.sr-only').forEach((node) => node.remove());
      return copy.textContent.replace(/\s+/g, ' ').trim();
    });
}

// The real stores, not a mocked hook: what is under test is the gate the
// Footer composes from both of them.
beforeEach(() => {
  localStorage.clear();
  resetEntitlementForTests();
  resetFlagsForTests();
  vi.clearAllMocks();
});

describe('the Footer\'s Pro button', () => {
  it('shows nothing until either answer lands', () => {
    renderFooter();
    expect(upgradeButton()).toBeNull();
    expect(proButton()).toBeNull();
  });

  it('shows nothing while the flags are still unknown, even with the plan known', () => {
    setEntitlement({ plan: 'free' });
    renderFooter();
    expect(upgradeButton()).toBeNull();
  });

  it('shows nothing while the plan is still unknown, even with the flag on', () => {
    setFlags({ pro: true });
    renderFooter();
    expect(upgradeButton()).toBeNull();
  });

  it('stays hidden when pro is off', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
    renderFooter();
    expect(upgradeButton()).toBeNull();
  });

  it('stays hidden for a Pro user too when pro is off', () => {
    setEntitlement(PRO);
    setFlags({ pro: false });
    renderFooter();
    expect(proButton()).toBeNull();
  });

  // What an offline load or a failed session call records: known, all off.
  it('stays hidden when the server sent no flags at all', () => {
    setEntitlement({ plan: 'free' });
    setFlags(null);
    renderFooter();
    expect(upgradeButton()).toBeNull();
  });

  it('offers the upgrade to a free user once the flag is on', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    expect(upgradeButton()).toBeInTheDocument();
    // The full label, now that the footer has room for it (#160).
    expect(upgradeButton()).toHaveTextContent('Upgrade to Pro');
  });

  it('shows the Pro badge to a Pro user once the flag is on', () => {
    setEntitlement(PRO);
    setFlags({ pro: true });
    renderFooter();
    expect(proButton()).toBeInTheDocument();
    expect(upgradeButton()).toBeNull();
  });

  it('appears the moment the session answer lands, without a remount', () => {
    renderFooter();
    expect(upgradeButton()).toBeNull();

    act(() => {
      setEntitlement({ plan: 'free' });
      setFlags({ pro: true });
    });
    expect(upgradeButton()).toBeInTheDocument();
  });

  // Before the launch the button stays in its place, locked, and says what is
  // coming instead of selling a plan nobody can buy yet.
  it('shows a locked Pro button while pro is off, for every plan', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
    const free = renderFooter();
    expect(proSoonButton()).toBeInTheDocument();
    free.unmount();

    setEntitlement(PRO);
    renderFooter();
    expect(proSoonButton()).toBeInTheDocument();
    expect(proButton()).toBeNull();
  });

  it('shows no locked Pro button before the flags land, or once pro is on', () => {
    setEntitlement({ plan: 'free' });
    const view = renderFooter();
    expect(proSoonButton()).toBeNull();

    act(() => setFlags({ pro: true }));
    view.rerender(
      <ToastProvider>
        <Footer />
      </ToastProvider>
    );
    expect(proSoonButton()).toBeNull();
    expect(upgradeButton()).toBeInTheDocument();
  });

  it('leaves the other footer buttons alone whatever the flag says', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
    const off = renderFooter();
    expect(screen.getByRole('button', { name: /feedback/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /buy me a coffee/i })).toBeInTheDocument();
    off.unmount();

    setFlags({ pro: true });
    renderFooter();
    expect(screen.getByRole('button', { name: /feedback/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /buy me a coffee/i })).toBeInTheDocument();
  });
});

describe('the "New" badge on the Upgrade button', () => {
  const badge = () => screen.queryByText('New');
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('marks the Upgrade button for a free user once Pro is released', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    expect(upgradeButton()).toContainElement(badge());
  });

  it('is not on a Pro user\'s button', () => {
    setEntitlement(PRO);
    setFlags({ pro: true });
    renderFooter();
    expect(badge()).toBeNull();
  });

  it('goes the moment the announcement is answered, without a remount', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    expect(badge()).toBeInTheDocument();

    act(() => {
      markPromptAnswered(PRO_LAUNCH_PROMPT);
    });
    expect(badge()).toBeNull();
    expect(upgradeButton()).toBeInTheDocument();
  });

  it('is gone once the badge window after the announcement has passed', () => {
    markPromptShown(PRO_LAUNCH_PROMPT, Date.now() - (PRO_LAUNCH_BADGE_DAYS + 1) * DAY_MS);
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    expect(upgradeButton()).toBeInTheDocument();
    expect(badge()).toBeNull();
  });
});

// #160: one footer in both looks, three equal columns, left to right: Feedback,
// the Pro slot, Buy me a coffee. Each label in full.
describe('the footer\'s three columns', () => {
  it('reads Feedback, Pro coming soon, Buy me a coffee while pro is off', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
    renderFooter();
    expect(columnLabels()).toEqual(['Feedback', 'Pro coming soon', 'Buy me a coffee']);
  });

  it('reads Feedback, Upgrade to Pro, Buy me a coffee for a free plan once pro is on', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    expect(columnLabels()).toEqual(['Feedback', 'Upgrade to Pro', 'Buy me a coffee']);
  });

  it('reads Feedback, Pro, Buy me a coffee for a Pro plan', () => {
    setEntitlement(PRO);
    setFlags({ pro: true });
    renderFooter();
    expect(columnLabels()).toEqual(['Feedback', 'Pro', 'Buy me a coffee']);
  });

  it('has no separate Review button: it moved into the Feedback menu', () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
    renderFooter();
    expect(screen.queryByRole('button', { name: /review/i })).toBeNull();
    expect(screen.queryByText('Send Us Feedback')).toBeNull();
  });

  it('opens the Upgrade dialog from "Upgrade to Pro"', async () => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: true });
    renderFooter();
    fireEvent.click(upgradeButton());
    // The Upgrade dialog's club-code field, as in the new look's sheet.
    expect(await screen.findByLabelText(/already on pro through your club/i)).toBeInTheDocument();
  });
});

// #160: Send Us Feedback and Review merge into one Feedback column with a small
// menu above it.
describe('the Feedback menu', () => {
  const feedbackButton = () => within(screen.getByRole('contentinfo')).getByRole('button', { name: /feedback/i });
  const openFeedback = () => fireEvent.click(feedbackButton());
  const item = (name) => screen.queryByRole('menuitem', { name });
  const getItem = (name) => screen.getByRole('menuitem', { name });

  beforeEach(() => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
  });

  it('is closed until Feedback is pressed, then offers Send feedback and Rate the app', () => {
    renderFooter();
    expect(item('Send feedback')).toBeNull();
    expect(item('Rate the app')).toBeNull();

    openFeedback();
    expect(getItem('Send feedback')).toBeInTheDocument();
    expect(getItem('Rate the app')).toBeInTheDocument();
  });

  it('"Send feedback" opens the feedback form, records it, and closes the menu', async () => {
    renderFooter();
    openFeedback();
    fireEvent.click(getItem('Send feedback'));

    expect(await screen.findByRole('heading', { name: 'Send Us Feedback' })).toBeInTheDocument();
    await waitFor(() =>
      expect(trackEvent.mock.calls.map(([name]) => name)).toContain('feedback_button_clicked')
    );
    expect(item('Rate the app')).toBeNull();
  });

  it('"Rate the app" opens the listing and retires the review ask once it opened', async () => {
    openExternalUrl.mockResolvedValue(true);
    renderFooter();
    openFeedback();
    await act(async () => {
      fireEvent.click(getItem('Rate the app'));
    });

    expect(openExternalUrl).toHaveBeenCalledWith(ZOOM_MARKETPLACE_REVIEW_URL);
    expect(trackEvent).toHaveBeenCalledWith('review_prompt_accepted', {
      destination: 'zoom_marketplace',
      source: 'footer',
    });
    await waitFor(() => expect(loadPromptState().prompts[REVIEW_PROMPT]?.resolution).toBe('answered'));
    expect(item('Send feedback')).toBeNull();
  });

  it('"Rate the app" leaves the review ask alone when the listing did not open', async () => {
    openExternalUrl.mockResolvedValue(false);
    renderFooter();
    openFeedback();
    await act(async () => {
      fireEvent.click(getItem('Rate the app'));
    });

    expect(openExternalUrl).toHaveBeenCalledWith(ZOOM_MARKETPLACE_REVIEW_URL);
    expect(trackEvent).toHaveBeenCalledWith('review_prompt_accepted', {
      destination: 'zoom_marketplace',
      source: 'footer',
    });
    expect(loadPromptState().prompts[REVIEW_PROMPT]?.resolution).not.toBe('answered');
  });

  it('closes on Escape', () => {
    renderFooter();
    openFeedback();
    expect(getItem('Send feedback')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' });
    expect(item('Send feedback')).toBeNull();
  });

  it('closes on a click outside', () => {
    render(
      <ToastProvider>
        <p>elsewhere</p>
        <Footer />
      </ToastProvider>
    );
    openFeedback();
    expect(getItem('Send feedback')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    fireEvent.click(screen.getByText('elsewhere'));
    expect(item('Send feedback')).toBeNull();
  });
});

// #160: a thank-you, never a paywall. The Zoom app can only open allow-listed
// domains, so it opens the toastmusters.com redirect, not buymeacoffee.com.
describe('"Buy me a coffee" in the Zoom panel', () => {
  const PATRON_REDIRECT_URL = 'https://www.toastmusters.com/coffee';
  const coffeeButton = () => screen.getByRole('button', { name: /buy me a coffee/i });

  beforeEach(() => {
    setEntitlement({ plan: 'free' });
    setFlags({ pro: false });
  });

  it('opens the toastmusters.com redirect and records the click for the classic look', async () => {
    openExternalUrl.mockResolvedValue(true);
    renderFooter();
    await act(async () => {
      fireEvent.click(coffeeButton());
    });

    expect(openExternalUrl).toHaveBeenCalledWith(PATRON_REDIRECT_URL);
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith('cta_clicked', {
        cta: 'patron',
        location: 'zoom-footer',
        look: 'classic',
      })
    );
    expect(screen.queryByText(/buymeacoffee\.com\/shuhao/)).toBeNull();
  });

  it('names buymeacoffee.com/shuhao in a toast when the browser did not open', async () => {
    openExternalUrl.mockResolvedValue(false);
    renderFooter();
    await act(async () => {
      fireEvent.click(coffeeButton());
    });

    expect(openExternalUrl).toHaveBeenCalledWith(PATRON_REDIRECT_URL);
    expect(await screen.findByText(/buymeacoffee\.com\/shuhao/)).toBeInTheDocument();
  });

  it('is there for a Pro plan too, and unlocks nothing', () => {
    setEntitlement(PRO);
    setFlags({ pro: true });
    renderFooter();
    expect(coffeeButton()).toBeInTheDocument();
    expect(proButton()).toBeInTheDocument();
  });
});
