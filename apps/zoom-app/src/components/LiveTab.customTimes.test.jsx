import '@testing-library/jest-dom';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer, useTimerTick } from '../context/TimerContext';
import LiveTab from './LiveTab';
import TimerTab from '../b/TimerTab';

vi.mock('../utils/zoomSdk', () => ({
  getVideoState: vi.fn().mockResolvedValue(null),
  setVideoState: vi.fn(),
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  clearVideoPipelines: vi.fn().mockResolvedValue({ ok: true, declined: false, ungranted: [], lostBackground: false }),
  isOverlayActive: vi.fn(() => false),
  getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
  getSdkStatus: vi.fn(() => ({ initialized: true, available: false, sdkExists: false, missingApis: [], apiCount: 0 })),
  setLogCallback: vi.fn(),
  getOverlayMode: vi.fn(() => 'camera'),
  setOverlayMode: vi.fn().mockResolvedValue(undefined),
  getOverlayTimePosition: vi.fn(() => ({ x: 0.18, y: 0.3 })),
  setOverlayTimePosition: vi.fn(),
  getOverlayTimeScale: vi.fn(() => 0.18),
  setOverlayTimeScale: vi.fn((scale) => scale),
  OVERLAY_TIME_SCALE_MIN: 0.06,
  OVERLAY_TIME_SCALE_MAX: 0.45,
  OVERLAY_TIME_SCALE_STEP: 0.09,
  isOverlayTimeVisible: vi.fn(() => true),
  setOverlayTimeVisible: vi.fn(),
  setOverlayTimeLabel: vi.fn(),
  setPopoutChangeCallback: vi.fn(),
  setShareChangeCallback: vi.fn(),
  setAppShare: vi.fn(),
  setAppPopout: vi.fn(),
  isAppShareActive: vi.fn(() => false),
  isAppPoppedOut: vi.fn(() => false),
  isVideoOverlayMode: vi.fn((mode) => mode !== 'stage'),
  getClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  setClubBadgePlacement: vi.fn((patch) => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true, ...patch })),
  resetClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  isClubBadgeMoved: vi.fn(() => false),
  getZoomParticipants: vi.fn().mockResolvedValue({ participants: [], role: 'host', restricted: false }),
  getCardFileUrl: vi.fn((file) => `/cards/${file}`),
  notifyCardImagesChanged: vi.fn(),
  preloadBackgroundImages: vi.fn(),
  notifyOwnBackgroundChanged: vi.fn(),
  applyOwnBackground: vi.fn(),
  removeOwnBackground: vi.fn(),
  openExternalUrl: vi.fn(async () => true),
  OVERLAY_MODE_CARD: 'card',
  OVERLAY_MODE_CAMERA: 'camera',
  OVERLAY_MODE_STAGE: 'stage',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(async () => ({ identified: false })),
  getSessionToken: vi.fn(() => null),
}));

/**
 * #379: the times of the Custom role. Set by hand on the Timer tab, they stay
 * until they are changed or another role is picked, whatever tab or look the
 * panel shows meanwhile. Until then the role's saved times apply, an edit of them
 * included. And whichever they are, the fields, the card and START say the same.
 */
const SET = { green: 15, yellow: 30, red: 45, graceAfterRed: 15 };
const SAVED = DEFAULT_ROLE_RULES.Custom;
const EDITED = { green: 90, yellow: 120, red: 150, graceAfterRed: 20 };
const ANA = { id: 'a', name: 'Ana', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'], completed: false };
const CY = { id: 'c', name: 'Cy', role: 'Custom', rules: EDITED, completed: false };

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const control = (name) => document.querySelector(`[data-ph-capture-attribute-control="${name}"]`);

/** Opens the new look's speaker popover, where the name field and Update are. */
const openSpeaker = () => {
  const field = () => screen.queryByRole('textbox', { name: 'Type a name, or pick one' });
  if (!field()) fireEvent.click(within(screen.getByTestId('timer-card')).getByRole('button', { name: /^(Speaker|Who's speaking)/ }));
  return field();
};

const LOOKS = {
  today: {
    view: <LiveTab />,
    pick: (role) => fireEvent.change(document.querySelector('select'), { target: { value: role } }),
    set: (field, seconds) => {
      fireEvent.change(control(`time-${field}-min`), { target: { value: String(Math.floor(seconds / 60)) } });
      fireEvent.change(control(`time-${field}-sec`), { target: { value: String(seconds % 60) } });
    },
    field: (field) => Number(control(`time-${field}-min`).value) * 60 + Number(control(`time-${field}-sec`).value),
    card: (seconds) => `Blue phase (ends at 0${clock(seconds)})`,
    nameField: () => screen.getByPlaceholderText('Type speaker name...'),
  },
  new: {
    view: <TimerTab onGoToAgenda={() => {}} onOpenRules={() => {}} />,
    pick: (role) => {
      fireEvent.click(screen.getByRole('button', { name: /^Timing role/ }));
      fireEvent.click(screen.getAllByRole('option').find((option) => option.textContent.startsWith(role)));
    },
    set: (field, seconds) => {
      fireEvent.change(control(`time-${field}`), { target: { value: clock(seconds) } });
      fireEvent.blur(control(`time-${field}`));
    },
    field: (field) => {
      const [minutes, seconds] = control(`time-${field}`).value.split(':').map(Number);
      return minutes * 60 + seconds;
    },
    card: (seconds) => `Ready · green at ${clock(seconds)}`,
    nameField: () => openSpeaker(),
  },
};

const ctx = {};
function Shell({ shown }) {
  Object.assign(ctx, useTimer(), useTimerTick());
  return LOOKS[shown]?.view ?? null;
}
const panel = (shown) => (
  <ToastProvider>
    <TimerProvider>
      <Shell shown={shown} />
    </TimerProvider>
  </ToastProvider>
);

describe.each(['today', 'new'])('the times of the Custom role, %s look (#379)', (name) => {
  const look = LOOKS[name];
  let view;
  const show = (shown) => view.rerender(panel(shown));
  /** To another tab and back: the Timer tab unmounts, the timer context stays. */
  const visitAnotherTab = (meanwhile = () => {}) => {
    show('another tab');
    act(meanwhile);
    show(name);
  };
  const open = (agenda = []) => {
    localStorage.setItem('toastmaster_agenda', JSON.stringify(agenda));
    view = render(panel(name));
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
  /** A speaker added from the Timer tab, as the role it shows or this one. */
  const addSpeaker = (who, role) => {
    if (name === 'new') openSpeaker();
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
  const setByHand = () => ['green', 'yellow', 'red'].forEach((field) => look.set(field, SET[field]));

  /** The fields, the card before START, and the speech START begins all have these times. */
  const expectTimes = (times, shownLook = look) => {
    expect(['green', 'yellow', 'red'].map(shownLook.field)).toEqual([times.green, times.yellow, times.red]);
    expect(document.body).toHaveTextContent(shownLook.card(times.green));
    press('start');
    expect(ctx.isRunning).toBe(true);
    expect(ctx.currentSpeaker).toMatchObject({ role: 'Custom', rules: times });
  };

  beforeEach(() => localStorage.clear());

  it('set by hand, they stay after another tab was open', () => {
    open();
    look.pick('Custom');
    setByHand();
    visitAnotherTab();
    expectTimes(SET);
  });

  it('set by hand, they stay when the panel changes look', () => {
    open();
    look.pick('Custom');
    setByHand();
    const other = name === 'today' ? 'new' : 'today';
    show(other);
    expectTimes(SET, LOOKS[other]);
  });

  it('set by hand, they stay when the saved rules are edited', () => {
    open();
    look.pick('Custom');
    setByHand();
    act(() => ctx.updateRoleRules('Custom', EDITED));
    act(() => ctx.updateRoleRules('Ice Breaker', EDITED));
    visitAnotherTab();
    expectTimes(SET);
  });

  it('set by hand, they stay for the next speech', () => {
    open();
    look.pick('Custom');
    setByHand();
    speak('finish');
    visitAnotherTab();
    expectTimes(SET);
  });

  it('go back to the saved ones when another role was picked', () => {
    open();
    look.pick('Custom');
    setByHand();
    look.pick('Ice Breaker');
    look.pick('Custom');
    expectTimes(SAVED);
  });

  it('are the saved ones from the moment Custom is picked', () => {
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Custom: EDITED }));
    open();
    look.pick('Custom');
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules while none are set by hand', () => {
    open();
    look.pick('Custom');
    act(() => ctx.updateRoleRules('Custom', EDITED));
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules made on another tab after a speech', () => {
    open();
    look.pick('Custom');
    speak('finish');
    visitAnotherTab(() => ctx.updateRoleRules('Custom', EDITED));
    expectTimes(EDITED);
  });

  it('follow an edit of the saved rules made during a pause once the speech is reset', () => {
    open();
    look.pick('Custom');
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
    look.pick('Custom');
    setByHand();
    visitAnotherTab();
    // Ana is still on the clock as an Ice Breaker until Update.
    expect(ctx.currentSpeaker.role).toBe('Ice Breaker');
    look.nameField();
    update();
    expect(ctx.agenda[0]).toMatchObject({ role: 'Custom', rules: SET });
    expectTimes(SET);
  });

  it('set by hand for a loaded Custom row, they stay when its speaker is renamed', () => {
    open([CY]);
    act(() => ctx.loadSpeakerFromAgenda('c'));
    setByHand();
    fireEvent.change(look.nameField(), { target: { value: 'Cyd' } });
    update();
    expect(ctx.agenda[0]).toMatchObject({ name: 'Cyd', rules: EDITED });
    expectTimes({ ...SET, graceAfterRed: EDITED.graceAfterRed });
  });

  it('set by hand for a role staged on a loaded row, they are gone once another role was picked', () => {
    open([ANA]);
    act(() => ctx.loadSpeakerFromAgenda('a'));
    look.pick('Custom');
    setByHand();
    look.pick('Standard Speech');
    look.pick('Custom');
    expect(['green', 'yellow', 'red'].map(look.field)).toEqual([SAVED.green, SAVED.yellow, SAVED.red]);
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
    look.pick('Custom');
    setByHand();
    addSpeaker('Dan');
    expect(ctx.agenda[1]).toMatchObject({ name: 'Dan', role: 'Custom', rules: SET });
    speak('finish');
    expectTimes(SET);
  });

  it('set by hand are those of each speaker added while the one before speaks, and of the speech after them', () => {
    vi.useFakeTimers();
    open();
    look.pick('Custom');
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
    look.pick('Custom');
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
    look.pick('Custom');
    setByHand();
    turnTo();
    act(() => { for (const row of ctx.agenda) if (row.id !== ctx.activeSpeakerId) ctx.removeFromAgenda(row.id); });
    speak('finish');
    expectTimes(SAVED);
  });

  it('typed back to the saved ones are not set by hand: they follow an edit of the saved rules after the speech too', () => {
    open();
    look.pick('Custom');
    look.set('green', 15);
    look.set('green', SAVED.green);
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
    look.nameField();
    fireEvent.click(screen.getByRole('button', { name: /^Switch to quick timing/ }));
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Custom', rules: SAVED });

    act(() => ctx.loadSpeakerFromAgenda('c'));
    begin();
    look.nameField();
    fireEvent.click(screen.getByRole('button', { name: /^Switch to quick timing/ }));
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Custom', rules: EDITED });
    press('finish');
    expectTimes(SAVED);
  });
});
