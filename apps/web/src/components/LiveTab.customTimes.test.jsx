import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer, useTimerTick } from '../context/TimerContext';
import LiveTab from './LiveTab';

/**
 * #379 on the web, as in the Zoom app (LiveTab.customTimes.test.jsx there): the
 * times of the Custom role. Set by hand on the Live tab, they stay until they are
 * changed or another role is picked. Until then the role's saved times apply, an
 * edit of them included. And whichever they are, the fields, the card and START
 * say the same.
 */
const SET = { green: 15, yellow: 30, red: 45, graceAfterRed: 15 };
const SAVED = DEFAULT_ROLE_RULES.Custom;
const EDITED = { green: 90, yellow: 120, red: 150, graceAfterRed: 20 };
const ANA = { id: 'a', name: 'Ana', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'], completed: false };
const CY = { id: 'c', name: 'Cy', role: 'Custom', rules: EDITED, completed: false };

const clock = (seconds) => `0${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const control = (name) => document.querySelector(`[data-ph-capture-attribute-control="${name}"]`);

const pick = (role) => fireEvent.change(document.querySelector('select'), { target: { value: role } });
const set = (field, seconds) => {
  fireEvent.change(control(`time-${field}-min`), { target: { value: String(Math.floor(seconds / 60)) } });
  fireEvent.change(control(`time-${field}-sec`), { target: { value: String(seconds % 60) } });
};
const fieldValue = (field) => Number(control(`time-${field}-min`).value) * 60 + Number(control(`time-${field}-sec`).value);

const ctx = {};
function Shell({ tab }) {
  Object.assign(ctx, useTimer(), useTimerTick());
  return tab === 'live' ? <LiveTab /> : null;
}
const page = (tab) => (
  <MemoryRouter>
    <ToastProvider>
      <TimerProvider>
        <Shell tab={tab} />
      </TimerProvider>
    </ToastProvider>
  </MemoryRouter>
);

describe('web Live tab: the times of the Custom role (#379)', () => {
  let view;
  /** To another tab and back: the Live tab unmounts, the timer context stays. */
  const visitAnotherTab = (meanwhile = () => {}) => {
    view.rerender(page('report'));
    act(meanwhile);
    view.rerender(page('live'));
  };
  const open = (agenda = []) => {
    localStorage.setItem('toastmaster_agenda', JSON.stringify(agenda));
    view = render(page('live'));
  };
  const press = (button) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`, 'i') }));
  /** One second of speech, ended with this button. */
  const speak = (button) => {
    vi.useFakeTimers();
    press('start');
    act(() => { vi.advanceTimersByTime(1000); });
    press(button);
    vi.useRealTimers();
  };
  const update = () => fireEvent.click(screen.getByRole('button', { name: /^Update .* on the agenda$/ }));
  const setByHand = () => ['green', 'yellow', 'red'].forEach((field) => set(field, SET[field]));

  /** The fields, the card before START, and the speech START begins all have these times. */
  const expectTimes = (times) => {
    expect(['green', 'yellow', 'red'].map(fieldValue)).toEqual([times.green, times.yellow, times.red]);
    expect(document.body).toHaveTextContent(`Blue phase (ends at ${clock(times.green)})`);
    press('start');
    expect(ctx.isRunning).toBe(true);
    expect(ctx.currentSpeaker).toMatchObject({ role: 'Custom', rules: times });
  };

  beforeEach(() => localStorage.clear());

  it('set by hand, they stay after another tab was open', () => {
    open();
    pick('Custom');
    setByHand();
    visitAnotherTab();
    expectTimes(SET);
  });

  it('set by hand, they stay when the saved rules are edited', () => {
    open();
    pick('Custom');
    setByHand();
    act(() => ctx.updateRoleRules('Custom', EDITED));
    act(() => ctx.updateRoleRules('Ice Breaker', EDITED));
    visitAnotherTab();
    expectTimes(SET);
  });

  it('set by hand, they stay for the next speech', () => {
    open();
    pick('Custom');
    setByHand();
    speak('finish');
    visitAnotherTab();
    expectTimes(SET);
  });

  it('go back to the saved ones when another role was picked', () => {
    open();
    pick('Custom');
    setByHand();
    pick('Ice Breaker');
    pick('Custom');
    expectTimes(SAVED);
  });

  it('are the saved ones from the moment Custom is picked', () => {
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Custom: EDITED }));
    open();
    pick('Custom');
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules while none are set by hand', () => {
    open();
    pick('Custom');
    act(() => ctx.updateRoleRules('Custom', EDITED));
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules made on another tab after a speech', () => {
    open();
    pick('Custom');
    speak('finish');
    visitAnotherTab(() => ctx.updateRoleRules('Custom', EDITED));
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules made during a pause once the speech is reset', () => {
    open();
    pick('Custom');
    speak('stop');
    act(() => ctx.updateRoleRules('Custom', EDITED));
    expect(ctx.currentSpeaker.rules).toMatchObject(SAVED);
    press('reset');
    expectTimes(EDITED);
  });

  it('are those of the agenda row when it has its own', () => {
    open([ANA, CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    visitAnotherTab();
    expectTimes(EDITED);
  });

  it('set by hand for a role staged on a loaded row, they stay after another tab was open, and Update saves them', () => {
    open([ANA]);
    act(() => ctx.loadSpeakerFromAgenda('a'));
    pick('Custom');
    setByHand();
    visitAnotherTab();
    // Ana is still on the clock as an Ice Breaker until Update.
    expect(ctx.currentSpeaker.role).toBe('Ice Breaker');
    update();
    expect(ctx.agenda[0]).toMatchObject({ role: 'Custom', rules: SET });
    expectTimes(SET);
  });

  it('set by hand for a loaded Custom row, they stay when its speaker is renamed', () => {
    open([CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    setByHand();
    fireEvent.change(screen.getByPlaceholderText('Type speaker name...'), { target: { value: 'Cyd' } });
    update();
    expect(ctx.agenda[0]).toMatchObject({ name: 'Cyd', rules: EDITED });
    expectTimes({ ...SET, graceAfterRed: EDITED.graceAfterRed });
  });

  it('of any other role follow an edit of the saved rules too, on the clock or loaded after it', () => {
    open([ANA]);
    pick('Ice Breaker');
    act(() => ctx.updateRoleRules('Ice Breaker', EDITED));
    expect(document.body).toHaveTextContent('Blue phase (ends at 01:30)');
    pick('Standard Speech');
    act(() => ctx.loadSpeakerFromAgenda('a'));
    expect(document.body).toHaveTextContent('Blue phase (ends at 01:30)');
  });
});
