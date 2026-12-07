import '@testing-library/jest-dom';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { trackEvent } from '../utils/posthog';
import NewLookTour, { TOUR_STEPS } from './NewLookTour';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

/** The page the tour walks: one element per step, as design B marks them. */
function Targets({ skip = [] }) {
  return (
    <div>
      {['tabs', 'speaker', 'preview', 'swatches', 'look', 'more']
        .filter((id) => !skip.includes(id))
        .map((id) => (
          <div key={id} data-tour={id}>
            {id}
          </div>
        ))}
      <button type="button">Learn more</button>
    </div>
  );
}

const card = () => screen.queryByRole('dialog');
const counter = (text) => expect(card()).toHaveTextContent(text);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the new-look tour', () => {
  it('names every change design B made, each tied to an element on the page', () => {
    expect(TOUR_STEPS.map((step) => step.id)).toEqual(['tabs', 'speaker', 'preview', 'look', 'more']);
    for (const step of TOUR_STEPS) {
      expect(step.title).toBeTruthy();
      expect(step.body.length).toBeGreaterThan(20);
    }
  });

  it('walks the steps with Next and Back, and Done reports it finished', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <NewLookTour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 5');
    expect(screen.getByRole('dialog', { name: 'Agenda, Timer, Report' })).toHaveAttribute('data-step', 'tabs');
    expect(screen.getByTestId('new-look-tour-spot')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    // Focus goes to Next, so Return walks the tour.
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    counter('2 of 5');
    expect(card()).toHaveAttribute('data-step', 'speaker');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    counter('1 of 5');

    for (const id of ['speaker', 'preview', 'look', 'more']) {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(card()).toHaveAttribute('data-step', id);
    }
    counter('5 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('new_look_tour_closed', {
      surface: 'zoom',
      step: 5,
      steps: 5,
      completed: true,
      how: 'done',
    });
  });

  it('follows the arrow keys, and Escape closes it where it was', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <NewLookTour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    counter('3 of 5');
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    counter('2 of 5');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('new_look_tour_closed', {
      surface: 'zoom',
      step: 2,
      steps: 5,
      completed: false,
      how: 'escape',
    });
  });

  it('closes from its ×, counted once', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <NewLookTour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Close the tour' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('new_look_tour_closed', expect.objectContaining({ step: 1, how: 'close' }));
  });

  it('leaves out a step whose element is not on the page', async () => {
    render(
      <>
        <Targets skip={['look']} />
        <NewLookTour onClose={() => {}} waitMs={0} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 4');
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(card()).toHaveAttribute('data-step', 'more');
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('waits for the Timer tab to land before it starts', async () => {
    const { rerender } = render(
      <>
        <Targets skip={['speaker', 'preview', 'swatches', 'look']} />
        <NewLookTour onClose={() => {}} />
      </>
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(card()).toBeNull();
    rerender(
      <>
        <Targets />
        <NewLookTour onClose={() => {}} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 5');
  });

  it('closes at once when there is nothing to show', async () => {
    const onClose = vi.fn();
    render(<NewLookTour onClose={onClose} waitMs={0} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(trackEvent).toHaveBeenCalledWith('new_look_tour_closed', expect.objectContaining({ steps: 0, how: 'empty' }));
  });

  it('gives focus back to what had it when the tour ends', async () => {
    const Harness = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Targets />
          <button type="button" onClick={() => setOpen(true)}>
            Start
          </button>
          {open && <NewLookTour onClose={() => setOpen(false)} />}
        </>
      );
    };
    render(<Harness />);
    const start = screen.getByRole('button', { name: 'Start' });
    start.focus();
    fireEvent.click(start);
    await waitFor(() => expect(card()).toBeInTheDocument());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(start).toHaveFocus();
  });
});
