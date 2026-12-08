import '@testing-library/jest-dom';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import GuideTour from './GuideTour';
import { CLASSIC_STEPS, NEW_LOOK_STEPS, PRO_CLASSIC_STEPS, PRO_NEW_LOOK_STEPS, guideStepsFor } from './guideSteps';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const NEW_IDS = ['tabs', 'speaker', 'preview', 'swatches', 'controls', 'look', 'more'];

/** The page the tour walks: one element per step, as design B marks them. */
function Targets({ skip = [], ids = NEW_IDS }) {
  return (
    <div>
      {ids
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
  resetFlagsForTests();
});

const Tour = (props) => <GuideTour look="new" source="banner" {...props} />;

describe('the guided tour', () => {
  it('walks each look from the tabs down, and ends on the menu it can be taken again from', () => {
    expect(NEW_LOOK_STEPS.map((step) => step.id)).toEqual(['tabs', 'poll-tab', 'speaker', 'preview', 'controls', 'look', 'more']);
    expect(CLASSIC_STEPS.map((step) => step.id)).toEqual(['tabs', 'poll-tab', 'speaker', 'timer', 'controls', 'display']);
    for (const step of [...NEW_LOOK_STEPS, ...CLASSIC_STEPS]) {
      expect(step.title).toBeTruthy();
      expect(step.body.length).toBeGreaterThan(20);
    }
    expect(NEW_LOOK_STEPS.at(-1).body).toMatch(/this tour again/);
    expect(CLASSIC_STEPS.at(-1).body).toMatch(/This tour is in the display menu/);
  });

  it('keeps the Poll tab step only while the polls flag is on', () => {
    const ids = (look, flags) => guideStepsFor(look, flags).map((step) => step.id);
    expect(ids('new')).toEqual(['tabs', 'speaker', 'preview', 'controls', 'look', 'more']);
    expect(ids('classic', { polls: false })).toEqual(['tabs', 'speaker', 'timer', 'controls', 'display']);
    expect(ids('new', { polls: true })).toEqual(['tabs', 'poll-tab', 'speaker', 'preview', 'controls', 'look', 'more']);
    expect(ids('classic', { polls: true })).toEqual(['tabs', 'poll-tab', 'speaker', 'timer', 'controls', 'display']);
    expect(guideStepsFor('nope', { polls: true })).toEqual([]);
    for (const look of ['new', 'classic']) {
      expect(guideStepsFor(look, { polls: true })[1].body).toMatch(/Best Speaker/);
    }
  });

  it('walks the Poll tab right after the tabs while polls are on', async () => {
    setFlags({ polls: true });
    render(
      <>
        <Targets ids={['tabs', 'poll-tab', 'speaker', 'timer', 'swatches', 'controls', 'display']} />
        <GuideTour look="classic" source="menu" onClose={() => {}} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 6');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(card()).toHaveAttribute('data-step', 'poll-tab');
    expect(screen.getByRole('dialog', { name: 'Poll, at the end' })).toBeInTheDocument();
    counter('2 of 6');
  });

  it('does not wait for a Poll tab while polls are off', async () => {
    setFlags({ polls: false });
    render(
      <>
        <Targets ids={['tabs', 'speaker', 'timer', 'swatches', 'controls', 'display']} />
        <GuideTour look="classic" source="menu" onClose={() => {}} waitMs={60_000} />
      </>
    );
    // Every step it wants is there, so it starts at once rather than after waitMs.
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 5');
  });

  it('counts the start, with the look and where it was started from', async () => {
    render(
      <>
        <Targets ids={['tabs', 'speaker', 'timer', 'swatches', 'controls', 'display']} />
        <GuideTour look="classic" source="menu" onClose={() => {}} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 5');
    expect(screen.getByRole('dialog', { name: 'Agenda, Live, Report' })).toHaveAttribute('data-step', 'tabs');
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'classic', source: 'menu' });
  });

  it('walks the steps with Next and Back, and Done reports it finished', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <Tour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 6');
    expect(screen.getByRole('dialog', { name: 'Agenda, Timer, Report' })).toHaveAttribute('data-step', 'tabs');
    expect(screen.getByTestId('guide-tour-spot')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    // Focus goes to Next, so Return walks the tour.
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    counter('2 of 6');
    expect(card()).toHaveAttribute('data-step', 'speaker');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    counter('1 of 6');

    for (const id of ['speaker', 'preview', 'controls', 'look', 'more']) {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(card()).toHaveAttribute('data-step', id);
    }
    counter('6 of 6');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('guide_closed', {
      surface: 'zoom',
      look: 'new',
      source: 'banner',
      step: 6,
      steps: 6,
      completed: true,
      how: 'done',
    });
  });

  it('follows the arrow keys, and Escape closes it where it was', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <Tour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    counter('3 of 6');
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    counter('2 of 6');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('guide_closed', {
      surface: 'zoom',
      look: 'new',
      source: 'banner',
      step: 2,
      steps: 6,
      completed: false,
      how: 'escape',
    });
  });

  it('closes from its ×, counted once', async () => {
    const onClose = vi.fn();
    render(
      <>
        <Targets />
        <Tour onClose={onClose} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Close the tour' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    // One start, one close.
    expect(trackEvent).toHaveBeenCalledTimes(2);
    expect(trackEvent).toHaveBeenCalledWith('guide_closed', expect.objectContaining({ step: 1, how: 'close' }));
  });

  it('leaves out a step whose element is not on the page', async () => {
    render(
      <>
        <Targets skip={['look']} />
        <Tour onClose={() => {}} waitMs={0} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 5');
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(card()).toHaveAttribute('data-step', 'more');
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('waits for the Timer tab to land before it starts', async () => {
    const { rerender } = render(
      <>
        <Targets skip={['speaker', 'preview', 'swatches', 'controls', 'look']} />
        <Tour onClose={() => {}} />
      </>
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(card()).toBeNull();
    rerender(
      <>
        <Targets />
        <Tour onClose={() => {}} />
      </>
    );
    await waitFor(() => expect(card()).toBeInTheDocument());
    counter('1 of 6');
  });

  it('closes at once when there is nothing to show', async () => {
    const onClose = vi.fn();
    render(<Tour onClose={onClose} waitMs={0} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(trackEvent).toHaveBeenCalledWith('guide_closed', expect.objectContaining({ steps: 0, how: 'empty' }));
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
          {open && <Tour onClose={() => setOpen(false)} />}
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

  describe('the Pro tour', () => {
    it('walks what Pro adds, each step on a release flag where it has one, and ends on the Pro button', () => {
      const ids = (look, flags) => guideStepsFor(look, flags, 'pro').map((step) => step.id);
      expect(ids('new', { sounds: true, agenda_ai: true, polls: true })).toEqual([
        'look-sounds', 'look-cards', 'more', 'agenda-tab', 'poll-tab', 'pro-footer',
      ]);
      expect(ids('new', {})).toEqual(['look-cards', 'more', 'pro-footer']);
      expect(ids('classic', { sounds: true, agenda_ai: true, polls: true })).toEqual([
        'pro-sounds', 'pro-cards', 'agenda-tab', 'poll-tab', 'pro-footer',
      ]);
      expect(ids('classic', { sounds: true })).toEqual(['pro-sounds', 'pro-cards', 'pro-footer']);
      for (const step of [...PRO_NEW_LOOK_STEPS, ...PRO_CLASSIC_STEPS]) {
        expect(step.title).toBeTruthy();
        expect(step.body.length).toBeGreaterThan(20);
      }
      expect(PRO_NEW_LOOK_STEPS.at(-1).body).toMatch(/This tour is there too/);
    });

    it('says it is the Pro tour in its events', async () => {
      setFlags({ sounds: true });
      render(
        <>
          <Targets ids={['look-sounds', 'look-cards', 'more', 'pro-footer']} />
          <GuideTour look="new" tour="pro" source="pro_sheet" onClose={() => {}} />
        </>
      );
      await waitFor(() => expect(card()).toBeInTheDocument());
      counter('1 of 4');
      expect(screen.getByRole('dialog', { name: 'Sounds' })).toHaveAttribute('data-step', 'look-sounds');
      expect(trackEvent).toHaveBeenCalledWith('guide_opened', { surface: 'zoom', look: 'new', source: 'pro_sheet', tour: 'pro' });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(trackEvent).toHaveBeenCalledWith('guide_closed', expect.objectContaining({ tour: 'pro', how: 'escape', steps: 4 }));
    });
  });
});
