import '@testing-library/jest-dom';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { DEFAULT_ROLE_RULES, loadTimerSession, resetEntitlementForTests, resetFlagsForTests, resetSoundSettingsForTests, setEntitlement, setFlags, updateSoundSettings } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider, useTimer, useTimerTick } from '../context/TimerContext';
import { soundEngine } from '../hooks/useSounds';
import { applyOverlay } from '../utils/zoomSdk';
import LiveTab from './LiveTab';
import TimerSounds from './TimerSounds';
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
  return <>{LOOKS[shown]?.view}<TimerSounds /></>;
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

/**
 * #384: a Custom time changed while its speech is under way. The clock runs on and
 * the speech takes the new times, once the typing pauses and if they are in order.
 * Today's look only: the new one shows no time fields during a speech.
 */
describe("the times of a Custom speech under way, today's look (#384)", () => {
  const look = LOOKS.today;
  const BEA = { id: 'b', name: 'Bea', role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'], completed: false };
  let view;
  const press = (button) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`, 'i') }));
  const wait = (seconds) => act(() => { vi.advanceTimersByTime(seconds * 1000); });
  /** Long enough for the speech to take the times, and for its clock to tick after that. */
  const typingPauses = () => wait(1.5);
  const setTimes = (times) => Object.entries(times).forEach(([field, seconds]) => look.set(field, seconds));
  const fields = () => ['green', 'yellow', 'red'].map(look.field);
  const phase = () => document.body.textContent.match(/(Blue|Green|Yellow|Red) phase( \(ends at [\d:]+\))?/)[0];
  /** The colour the video was last given. */
  const onVideo = () => applyOverlay.mock.lastCall[0].match(/(\w+)\.png$/)[1];
  /** A Custom speech this many seconds in, at the saved 0:30, 0:45 and 1:00 or as the row with this id. */
  const speakFor = (seconds, { agenda = [], row } = {}) => {
    localStorage.setItem('toastmaster_agenda', JSON.stringify(agenda));
    view = render(panel('today'));
    if (row) act(() => ctx.loadSpeakerFromAgenda(row));
    else look.pick('Custom');
    press('start');
    wait(seconds);
    applyOverlay.mockClear();
  };

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetEntitlementForTests();
    resetFlagsForTests();
    resetSoundSettingsForTests();
  });

  it('changed, they apply to the fields, the card, the video and the report row, and the clock runs on', () => {
    speakFor(20);
    fireEvent.change(look.nameField(), { target: { value: 'Ana' } });
    setTimes({ green: 5, yellow: 10, red: 15, grace: 2 });
    expect(ctx.isRunning).toBe(true);
    typingPauses();
    expect(fields()).toEqual([5, 10, 15]);
    expect(ctx.currentStatus).toBe('red');
    expect(phase()).toBe('Red phase');
    // Red only, with no colour before it, and not as a threshold crossed just now: that reports its delay.
    expect(new Set(applyOverlay.mock.calls.map((call) => call.join()))).toEqual(new Set(['/backgrounds/red.png']));
    expect(ctx.elapsedTime).toBeCloseTo(21.5, 1);
    // What a closed app comes back with.
    expect(loadTimerSession().speaker.rules).toEqual({ green: 5, yellow: 10, red: 15, graceAfterRed: 2 });
    wait(4);
    press('finish');
    expect(ctx.reports).toMatchObject([
      { name: 'Ana', role: 'Custom', duration: '00:25', color: 'red', comments: 'Passed red by 10 seconds (Disqualified)', disqualified: true },
    ]);
  });

  it('later than the time spoken, they turn the card back, and the colours come at them', () => {
    speakFor(50);
    expect(phase()).toBe('Yellow phase (ends at 01:00)');
    setTimes({ red: 120, yellow: 90, green: 60 });
    typingPauses();
    expect([phase(), onVideo()]).toEqual(['Blue phase (ends at 01:00)', 'blue']);
    wait(9);
    expect([phase(), onVideo()]).toEqual(['Green phase (ends at 01:30)', 'green']);
    press('finish');
    expect(ctx.reports).toMatchObject([{ duration: '01:00', color: 'green', comments: '', disqualified: false }]);
  });

  it('half typed, they change no colour', () => {
    speakFor(20);
    fireEvent.click(screen.getByRole('button', { name: 'seconds' }));
    const seen = [];
    for (const typed of ['0', '2', '25']) {
      fireEvent.change(control('time-green-seconds'), { target: { value: typed } });
      wait(0.4);
      seen.push(ctx.currentStatus, phase());
    }
    expect(control('time-green-seconds')).toHaveValue(25);
    expect(new Set(seen)).toEqual(new Set(['blue', 'Blue phase (ends at 00:30)']));
    typingPauses();
    expect(phase()).toBe('Blue phase (ends at 00:25)');
    expect(applyOverlay).not.toHaveBeenCalled();
  });

  it('out of order, they wait in the fields and the speech keeps the times it had', () => {
    speakFor(20);
    look.set('green', 90);
    typingPauses();
    expect(fields()).toEqual([90, 45, 60]);
    expect(document.body).toHaveTextContent('Yellow must be greater than Green');
    expect(phase()).toBe('Blue phase (ends at 00:30)');
    // Another tab and back: still there.
    view.rerender(panel('another tab'));
    view.rerender(panel('today'));
    expect(fields()).toEqual([90, 45, 60]);
    wait(10);
    expect(phase()).toBe('Green phase (ends at 00:45)');
    press('stop');
    press('continue');
    expect(ctx.isRunning).toBe(true);
    setTimes({ yellow: 100, red: 110 });
    typingPauses();
    expect([phase(), onVideo()]).toEqual(['Blue phase (ends at 01:30)', 'blue']);
    expect(document.body).not.toHaveTextContent('must be greater than');
  });

  it('out of order at FINISH, the report row has the times the speech had, and START asks for an order', () => {
    speakFor(40);
    look.set('green', 90);
    press('finish');
    expect(ctx.reports).toMatchObject([{ duration: '00:40', color: 'green', comments: '', disqualified: false }]);
    expect(fields()).toEqual([90, 45, 60]);
    press('start');
    expect(ctx.isRunning).toBe(false);
    expect(document.body).toHaveTextContent('Invalid timing rules');
  });

  it('out of order, they end with their speech: the next Custom speaker on the agenda has their own', () => {
    const DEE = { ...CY, id: 'd', name: 'Dee', rules: { green: 20, yellow: 40, red: 50, graceAfterRed: 5 } };
    speakFor(20, { agenda: [CY, DEE], row: 'c' });
    look.set('green', 200);
    press('finish');
    expect(ctx.currentSpeaker.name).toBe('Dee');
    expect(fields()).toEqual([20, 40, 50]);
  });

  it('typed right before FINISH, they count in the report row', () => {
    speakFor(20);
    look.set('green', 15);
    press('finish');
    expect(ctx.reports).toMatchObject([{ duration: '00:20', color: 'green', comments: '', disqualified: false }]);
  });

  it('changed during a pause, they show the right colour at once and the speech goes on from there', () => {
    speakFor(20);
    press('stop');
    setTimes({ green: 5, yellow: 10 });
    typingPauses();
    expect(ctx.isRunning).toBe(false);
    expect([phase(), onVideo()]).toEqual(['Yellow phase (ends at 01:00)', 'yellow']);
    expect(ctx.elapsedTime).toBe(20);
    press('continue');
    wait(10);
    expect(phase()).toBe('Yellow phase (ends at 01:00)');
    press('finish');
    expect(ctx.reports).toMatchObject([{ duration: '00:30', color: 'yellow', comments: '' }]);
  });

  it('changed while a swatch is held up in a pause, they take it down', () => {
    speakFor(20);
    press('stop');
    fireEvent.click(control('preview-red'));
    expect([phase(), onVideo()]).toEqual(['Red phase', 'red']);
    look.set('green', 15);
    expect([phase(), onVideo()]).toEqual(['Blue phase (ends at 00:30)', 'blue']);
    typingPauses();
    expect([phase(), onVideo()]).toEqual(['Green phase (ends at 00:45)', 'green']);
  });

  it('typed right before a swatch is pressed in a pause, they show once it is released', () => {
    speakFor(20);
    press('stop');
    look.set('green', 15);
    fireEvent.click(control('preview-red'));
    typingPauses();
    expect(phase()).toBe('Red phase');
    // Red only: the video never has the speech's own colour while the swatch is held.
    expect(new Set(applyOverlay.mock.calls.map(([url]) => url))).toEqual(new Set(['/backgrounds/red.png']));
    fireEvent.click(control('preview-red'));
    expect([phase(), onVideo()]).toEqual(['Green phase (ends at 00:45)', 'green']);
  });

  it('typed right before the app closes, they come back with the speech', () => {
    speakFor(20);
    setTimes({ green: 15, red: 90 });
    view.unmount();
    view = render(panel('today'));
    expect(fields()).toEqual([15, 45, 90]);
    expect([ctx.isRunning, phase(), onVideo()]).toEqual([true, 'Green phase (ends at 00:45)', 'green']);
  });

  it('out of order when the app closes, the speech comes back with the times it had', () => {
    speakFor(20);
    setTimes({ red: 90, green: 200 });
    view.unmount();
    view = render(panel('today'));
    expect(fields()).toEqual([30, 45, 60]);
    expect([ctx.isRunning, phase()]).toEqual([true, 'Blue phase (ends at 00:30)']);
  });

  it('with Green at 0, the panel says why the speech does not take them', () => {
    speakFor(20);
    look.set('green', 0);
    typingPauses();
    expect(document.body).toHaveTextContent('Green must be greater than 0');
    expect([fields(), phase()]).toEqual([[0, 45, 60], 'Blue phase (ends at 00:30)']);
  });

  it('changed during a pause, they are there after RESET, for the next speech', () => {
    speakFor(20);
    press('stop');
    look.set('green', 15);
    press('reset');
    typingPauses();
    expect(ctx.elapsedTime).toBe(0);
    expect(fields()).toEqual([15, 45, 60]);
    expect(phase()).toBe('Blue phase (ends at 00:15)');
    expect(ctx.reports).toEqual([]);
  });

  it('changed for an agenda speaker, they time the speech and leave the row as it is, which FINISH ticks off', () => {
    speakFor(20, { agenda: [CY, BEA], row: 'c' });
    setTimes({ green: 10, yellow: 15 });
    typingPauses();
    expect([phase(), ctx.activeSpeakerId]).toEqual(['Yellow phase (ends at 02:30)', 'c']);
    press('finish');
    expect(ctx.reports).toMatchObject([{ name: 'Cy', role: 'Custom', duration: '00:21', color: 'yellow', comments: '' }]);
    expect(ctx.agenda).toMatchObject([{ name: 'Cy', rules: EDITED, completed: true }, { name: 'Bea', completed: false }]);
    expect(ctx.currentSpeaker).toMatchObject({ name: 'Bea', role: 'Ice Breaker', rules: BEA.rules });
  });

  it('changed, they are set by hand: for a speaker added during the speech, and for the next one', () => {
    speakFor(5);
    setTimes({ green: 15, yellow: 30, red: 45 });
    typingPauses();
    act(() => ctx.updateRoleRules('Custom', EDITED));
    fireEvent.click(screen.getByRole('button', { name: /^Add a speaker/ }));
    fireEvent.change(screen.getByLabelText('New speaker’s name'), { target: { value: 'Dan' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add Dan/ }));
    expect(ctx.agenda).toMatchObject([{ name: 'Dan', role: 'Custom', rules: SET }]);
    press('finish');
    expect(fields()).toEqual([15, 30, 45]);
    expect(ctx.currentSpeaker).toMatchObject({ name: '', role: 'Custom', rules: SET });
  });

  it('typed back to the saved ones, they follow an edit of the saved rules after the speech', () => {
    speakFor(5);
    look.set('green', 15);
    typingPauses();
    look.set('green', SAVED.green);
    typingPauses();
    act(() => ctx.updateRoleRules('Custom', EDITED));
    expect(phase()).toBe('Blue phase (ends at 00:30)');
    press('finish');
    expect(fields()).toEqual([90, 120, 150]);
  });

  it('do not reach a role the speaker is given while they are typed', () => {
    speakFor(20, { agenda: [CY], row: 'c' });
    look.set('green', 10);
    look.pick('Ice Breaker');
    fireEvent.click(screen.getByRole('button', { name: /^Update .* on the agenda$/ }));
    typingPauses();
    expect(ctx.currentSpeaker).toMatchObject({ role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'] });
    expect([ctx.isRunning, phase()]).toEqual([true, 'Blue phase (ends at 04:00)']);
  });

  it('typed right before another tab is opened, they reach the speech and the video', () => {
    speakFor(20);
    look.set('green', 15);
    view.rerender(panel('another tab'));
    typingPauses();
    expect([ctx.currentStatus, onVideo()]).toEqual(['green', 'green']);
  });

  it('already passed, they sound the colour they give', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement({ plan: 'pro', status: 'active', entitled: true, source: 'subscription' });
    updateSoundSettings({ cues: true });
    const playCue = vi.spyOn(soundEngine, 'playCue').mockReturnValue(true);
    speakFor(20);
    look.set('green', 15);
    typingPauses();
    expect(playCue.mock.calls.map(([cue]) => cue)).toEqual(['green']);
    playCue.mockRestore();
  });
});
