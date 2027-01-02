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
  /** A running speech of one second. */
  const begin = () => {
    vi.useFakeTimers();
    press('start');
    act(() => { vi.advanceTimersByTime(1000); });
    vi.useRealTimers();
  };
  const update = () => fireEvent.click(screen.getByRole('button', { name: /^Update .* on the agenda$/ }));
  /** A speaker added from the Live tab, as the role it shows or this one. */
  const addSpeaker = (who, role) => {
    fireEvent.click(screen.getByRole('button', { name: /^Add a speaker/ }));
    fireEvent.change(screen.getByLabelText('New speaker’s name'), { target: { value: who } });
    if (role) fireEvent.change(screen.getByLabelText('Role for the new speaker'), { target: { value: role } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Add ${who}`) }));
  };
  /** A speech in which this speaker is added, so that FINISH puts them on the clock. Needs fake timers. */
  const finishWithNext = (who) => {
    press('start');
    act(() => { vi.advanceTimersByTime(1000); });
    addSpeaker(who);
    press('finish');
    expect(ctx.currentSpeaker.name).toBe(who);
  };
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

  it('set by hand for a role staged on a loaded row, they are gone once another role was picked', () => {
    open([ANA]);
    act(() => ctx.loadSpeakerFromAgenda('a'));
    pick('Custom');
    setByHand();
    pick('Standard Speech');
    pick('Custom');
    expect(['green', 'yellow', 'red'].map(fieldValue)).toEqual([SAVED.green, SAVED.yellow, SAVED.red]);
  });

  it.each(['loaded', 'speaking'])('of an agenda row are not those of a speaker added while it is %s', (when) => {
    open([CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    if (when === 'speaking') begin();
    addSpeaker('Dan');
    expect(ctx.agenda[1]).toMatchObject({ name: 'Dan', role: 'Custom', rules: SAVED, savedTimes: true });
  });

  it('set by hand are those of a speaker added next, and stay after that speech', () => {
    open([ANA]);
    pick('Custom');
    setByHand();
    addSpeaker('Dan');
    expect(ctx.agenda[1]).toMatchObject({ name: 'Dan', role: 'Custom', rules: SET });
    speak('finish');
    expectTimes(SET);
  });

  it('set by hand are those of each speaker added while the one before speaks, and of the speech after them', () => {
    vi.useFakeTimers();
    open();
    pick('Custom');
    setByHand();
    addSpeaker('Ann');
    ['Bea', 'Cal', 'Dee'].forEach(finishWithNext);
    expect(ctx.agenda.map((row) => [row.name, row.rules])).toEqual([['Ann', SET], ['Bea', SET], ['Cal', SET], ['Dee', SET]]);
    vi.useRealTimers();
    speak('finish');
    expectTimes(SET);
  });

  it('set by hand, then saved for the role, they follow the next edit of the saved rules once such a speaker is up', () => {
    vi.useFakeTimers();
    open();
    pick('Custom');
    setByHand();
    act(() => ctx.updateRoleRules('Custom', SET));
    addSpeaker('Ann');
    finishWithNext('Bea');
    act(() => ctx.updateRoleRules('Custom', EDITED));
    vi.useRealTimers();
    speak('finish');
    expectTimes(EDITED);
  });

  it.each([
    ['an agenda row with other times was loaded', () => act(() => ctx.loadSpeakerFromAgenda('c'))],
    ['speakers with other times were added', () => { addSpeaker('Eve', 'Ice Breaker'); addSpeaker('Dan', 'Custom'); }],
  ])('set by hand, they are gone once %s', (_, turnTo) => {
    open([ANA, CY]);
    pick('Custom');
    setByHand();
    turnTo();
    act(() => { for (const row of ctx.agenda) if (row.id !== ctx.activeSpeakerId) ctx.removeFromAgenda(row.id); });
    speak('finish');
    expectTimes(SAVED);
  });

  it('typed back to the saved ones are not set by hand: they follow an edit of the saved rules after the speech too', () => {
    open();
    pick('Custom');
    set('green', 15);
    set('green', SAVED.green);
    act(() => ctx.updateRoleRules('Custom', EDITED));
    speak('finish');
    expectTimes(EDITED);
  });

  it.each(['finish', 'reset'])('of an agenda row are not those of the next speech after %s', (button) => {
    open([CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    if (button === 'reset') speak('stop');
    button === 'reset' ? press('reset') : speak('finish');
    expectTimes(SAVED);
  });

  it('of an agenda row stay with it after "Switch to quick timing", but for a speech under way', () => {
    open([CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    fireEvent.click(screen.getByRole('button', { name: /^Switch to quick timing/ }));
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Custom', rules: SAVED });

    act(() => ctx.loadSpeakerFromAgenda('c'));
    begin();
    fireEvent.click(screen.getByRole('button', { name: /^Switch to quick timing/ }));
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Custom', rules: EDITED });
    press('finish');
    expectTimes(SAVED);
  });
});

/** The Zoom app does this since its releaseSpeaker; here the name came back with #379's first fix. */
describe('web Live tab: FINISH and RESET let go of the speaker', () => {
  const nameField = () => screen.getByPlaceholderText('Type speaker name...');
  const press = (button) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`, 'i') }));
  const speak = (...buttons) => {
    vi.useFakeTimers();
    press('start');
    act(() => { vi.advanceTimersByTime(1000); });
    buttons.forEach(press);
    vi.useRealTimers();
  };
  const open = (agenda = []) => {
    localStorage.setItem('toastmaster_agenda', JSON.stringify(agenda));
    return render(page('live'));
  };

  beforeEach(() => localStorage.clear());

  it.each([
    ['Custom', 'finish'], ['Custom', 'reset'], ['Ice Breaker', 'finish'], ['Ice Breaker', 'reset'],
  ])('%s, %s: no name in the field, after a rules edit and a tab visit too, and none on the next speech', (role, button) => {
    const view = open();
    pick(role);
    fireEvent.change(nameField(), { target: { value: 'Bob' } });
    speak(...(button === 'reset' ? ['stop', 'reset'] : ['finish']));
    expect(nameField()).toHaveValue('');
    act(() => ctx.updateRoleRules(role, EDITED));
    expect(nameField()).toHaveValue('');
    view.rerender(page('report'));
    view.rerender(page('live'));
    expect(nameField()).toHaveValue('');
    expect(document.querySelector('select')).toHaveValue(role);
    speak('finish');
    expect(ctx.reports.map((report) => report.name)).toEqual(button === 'reset' ? [''] : ['Bob', '']);
  });

  it.each(['finish', 'reset'])('%s lets go of the last agenda row with its name', (button) => {
    open([{ ...CY, rules: SAVED, savedTimes: true }]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    speak(...(button === 'reset' ? ['stop', 'reset'] : ['finish']));
    expect(nameField()).toHaveValue('');
    expect(ctx.activeSpeakerId).toBeNull();
    expect(ctx.agenda[0].completed).toBe(button === 'finish');
  });
});
