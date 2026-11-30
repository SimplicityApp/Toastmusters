import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Footer from './Footer';
import {
  REVIEW_PROMPT,
  ZOOM_MARKETPLACE_REVIEW_URL,
  loadPromptState,
} from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';

const TEST_ZOOM_URL = 'https://zoom.us/oauth/authorize?test=true';

beforeEach(() => {
  import.meta.env.VITE_ZOOM_OAUTH_REDIRECT = TEST_ZOOM_URL;
  vi.clearAllMocks();
});

describe('Footer', () => {
  it('"Add to Zoom" links to the VITE_ZOOM_OAUTH_REDIRECT env var', () => {
    render(<Footer />);

    const link = screen.getByRole('link', { name: /add to zoom/i });
    expect(link).toHaveAttribute('href', TEST_ZOOM_URL);
  });

  it('"Leave a Review" points at the Marketplace listing', () => {
    render(<Footer />);

    const link = screen.getByRole('link', { name: /leave a review/i });
    expect(link).toHaveAttribute('href', ZOOM_MARKETPLACE_REVIEW_URL);
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('reviewing from the footer stops the periodic review prompt', async () => {
    const user = userEvent.setup();
    render(<Footer />);

    await user.click(screen.getByRole('link', { name: /leave a review/i }));

    expect(trackEvent).toHaveBeenCalledWith('review_prompt_accepted', {
      destination: 'zoom_marketplace',
      source: 'footer',
    });
    expect(loadPromptState().prompts[REVIEW_PROMPT].resolution).toBe('answered');
  });
});

// #160: a fourth footer link, after "Leave a Review". A thank-you only.
describe('Footer "Buy me a coffee"', () => {
  const PATRON_URL = 'https://buymeacoffee.com/shuhao';

  it('links to the Buy Me a Coffee page in a new tab', () => {
    render(<Footer />);

    const link = screen.getByRole('link', { name: /buy me a coffee/i });
    expect(link).toHaveAttribute('href', PATRON_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('comes after "Leave a Review", with the other footer links still there', () => {
    render(<Footer />);

    const footer = screen.getByRole('contentinfo');
    const items = [...footer.querySelectorAll('a, button')].map((el) => el.textContent.trim());
    expect(items).toEqual(['Add to Zoom', 'Send Us Feedback', 'Leave a Review', 'Buy me a coffee']);
  });

  it('records the click as a patron call to action from the timer footer', async () => {
    const user = userEvent.setup();
    render(<Footer />);

    await user.click(screen.getByRole('link', { name: /buy me a coffee/i }));

    expect(trackEvent).toHaveBeenCalledWith('cta_clicked', {
      cta: 'patron',
      location: 'timer-footer',
      page: '/timer/app',
    });
  });
});
