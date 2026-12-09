import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { trackEvent } from '../utils/posthog';
import { NEW_LOOK_SURVEY_ID, NEW_LOOK_SURVEY_QUESTIONS } from '@toastmaster-timer/shared';
import NewLookFeedbackModal from './NewLookFeedbackModal';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

function renderModal() {
  const props = { onAnswered: vi.fn(), onDismiss: vi.fn() };
  render(<NewLookFeedbackModal isOpen {...props} />);
  return props;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the new look feedback sheet', () => {
  it('asks for a rating from 1 to 5, then an optional change', () => {
    renderModal();
    expect(screen.getByRole('dialog', { name: 'How do you like the new look?' })).toBeInTheDocument();
    const stars = screen.getAllByRole('radio');
    expect(stars.map((star) => star.textContent)).toEqual(['1', '2', '3', '4', '5']);
    expect(screen.getByText('Not for me')).toBeInTheDocument();
    expect(screen.getByText('Love it')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /What would you change\?/ })).toBeInTheDocument();
    // Nothing to send without a rating.
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('sends the rating and the comment, thanks, then closes as answered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { onAnswered, onDismiss } = renderModal();
    await userEvent.click(screen.getByRole('radio', { name: '4 of 5' }));
    expect(screen.getByRole('radio', { name: '4 of 5' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.type(screen.getByRole('textbox'), '  Bigger Start button  ');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(trackEvent).toHaveBeenCalledWith('new_look_feedback_sent', {
      rating: 4,
      has_comment: true,
      comment: 'Bigger Start button',
    });
    // To the PostHog survey, each answer under its question's id.
    expect(trackEvent).toHaveBeenCalledWith(
      'survey sent',
      expect.objectContaining({
        $survey_id: NEW_LOOK_SURVEY_ID,
        $survey_completed: true,
        [`$survey_response_${NEW_LOOK_SURVEY_QUESTIONS.rating}`]: '4',
        [`$survey_response_${NEW_LOOK_SURVEY_QUESTIONS.change}`]: 'Bigger Start button',
      })
    );
    expect(screen.getByRole('status')).toHaveTextContent('Thank you');
    act(() => vi.advanceTimersByTime(1600));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('sends a rating alone', async () => {
    renderModal();
    await userEvent.click(screen.getByRole('radio', { name: '2 of 5' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_feedback_sent', { rating: 2, has_comment: false, comment: undefined });
  });

  it('Not now dismisses without sending anything', async () => {
    const { onAnswered, onDismiss } = renderModal();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(trackEvent).not.toHaveBeenCalledWith('new_look_feedback_sent', expect.anything());
    expect(trackEvent).toHaveBeenCalledWith('survey dismissed', { $survey_id: NEW_LOOK_SURVEY_ID });
  });
});
