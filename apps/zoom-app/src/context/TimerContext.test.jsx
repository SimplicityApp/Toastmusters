import { renderHook, act } from '@testing-library/react';
import { ToastProvider } from './ToastContext';
import { TimerProvider, useTimer, useTimerTick, restoreTimerSession } from './TimerContext';
import { applyOverlay, removeOverlay, isOverlayActive, setOverlayTimeLabel, getBackgroundUrl } from '../utils/zoomSdk';
import { BREAK_ROLE, DEFAULT_ROLE_RULES, deriveBreakRules } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  getBackgroundUrl: vi.fn(() => '/backgrounds/blue.png'),
  isOverlayActive: vi.fn(() => false),
  getOverlayMode: vi.fn(() => 'card'),
  isVideoOverlayMode: vi.fn(() => true),
  setOverlayTimeLabel: vi.fn(),
  OVERLAY_MODE_CARD: 'card',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

function wrapper({ children }) {
  return (
    <ToastProvider>
      <TimerProvider>{children}</TimerProvider>
    </ToastProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('addToAgenda', () => {
  it('can make the new speaker current in the same tick it is added', () => {
    // The old shape — add, then loadSpeakerFromAgenda(id) — read the agenda
    // from the render the callback was created in, which cannot contain the new
    // item. Nothing happened, so the speaker was on the agenda but not active.
    const { result } = renderHook(() => useTimer(), { wrapper });

    let id;
    act(() => {
      id = result.current.addToAgenda({ name: 'Priya', role: 'Standard Speech' }, { activate: true });
    });

    expect(result.current.activeSpeakerId).toBe(id);
    expect(result.current.currentSpeaker?.name).toBe('Priya');
    expect(result.current.agenda.map((item) => item.name)).toEqual(['Priya']);
  });

  it('renames that speaker in place rather than adding a second one', () => {
    // What "Enter to rename" depends on: without the activation above there is
    // no active item, so correcting the name reads as a new speaker.
    const { result } = renderHook(() => useTimer(), { wrapper });

    let id;
    act(() => {
      id = result.current.addToAgenda({ name: 'Jon', role: 'Standard Speech' }, { activate: true });
    });
    act(() => {
      result.current.renameAgendaSpeaker(id, 'Jonathan');
    });

    expect(result.current.agenda.map((item) => item.name)).toEqual(['Jonathan']);
    expect(result.current.currentSpeaker?.name).toBe('Jonathan');
  });

  it('leaves the current speaker alone without activate', () => {
    // The agenda tab adds rows without moving the timer off whoever is speaking.
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.addToAgenda({ name: 'Priya', role: 'Standard Speech' });
    });

    expect(result.current.activeSpeakerId).toBeNull();
    expect(result.current.currentSpeaker).toBeNull();
    expect(result.current.agenda).toHaveLength(1);
  });
});

describe('analytics for an agenda change', () => {
  it('says which role was added or removed, never who', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });

    let id;
    act(() => {
      id = result.current.addToAgenda({ name: 'Priya', role: 'Standard Speech' });
    });
    act(() => {
      result.current.removeFromAgenda(id);
    });

    expect(trackEvent.mock.calls).toEqual([
      ['speaker_added', { role: 'Standard Speech' }],
      ['speaker_removed', { role: 'Standard Speech' }],
    ]);
  });
});

describe('importBulkSpeakers', () => {
  it('imports "Person (A)" as custom role A with its rules', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    const aRules = { green: 10, yellow: 20, red: 30, graceAfterRed: 10 };

    act(() => {
      result.current.addRoleRules('A', aRules);
    });
    let summary;
    act(() => {
      summary = result.current.importBulkSpeakers('Person (A)');
    });

    expect(summary).toEqual({ count: 1, needsRole: 0 });
    expect(result.current.agenda).toHaveLength(1);
    expect(result.current.agenda[0]).toMatchObject({ name: 'Person', role: 'A', rules: aRules });
  });

  it('imports a custom role whose rules were saved without a role order', () => {
    // Legacy saved rules and club presets published without `order` leave a
    // role in roleRules (and the dropdown) but out of customRoleOrder.
    const openerRules = { green: 60, yellow: 90, red: 120, graceAfterRed: 15 };
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Opener: openerRules }));
    const { result } = renderHook(() => useTimer(), { wrapper });

    expect(result.current.roleOptions).toContain('Opener');
    act(() => {
      result.current.importBulkSpeakers('Ana (Opener)');
    });

    expect(result.current.agenda[0]).toMatchObject({ name: 'Ana', role: 'Opener', rules: openerRules });
  });

  it('reports how many imported lines got a custom role', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.addRoleRules('A', { green: 10, yellow: 20, red: 30, graceAfterRed: 10 });
    });
    act(() => {
      result.current.importBulkSpeakers('Person (A)\nBob (Ice Breaker)');
    });

    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
      import_type: 'bulk',
      items_count: 2,
      custom_role_count: 1,
      needs_role_count: 0,
    });
  });

  it('imports (Take a Break) as a break with break rules, not a custom role', () => {
    // Zoom injects BREAK_ROLE into roleRules, so it sits in roleOptions, but it
    // is not a user role.
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.importBulkSpeakers('Ana (Take a Break)');
    });

    expect(result.current.agenda[0]).toMatchObject({ name: 'Ana', role: BREAK_ROLE, rules: deriveBreakRules(600) });
    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
      import_type: 'bulk',
      items_count: 1,
      custom_role_count: 0,
      needs_role_count: 0,
    });
  });

  it('imports (Table Topics Speech) with its own 1/1.5/2 min rules (#91 AC-1)', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.importBulkSpeakers('David Kim (Table Topics Speech)');
    });

    expect(result.current.agenda[0]).toMatchObject({
      name: 'David Kim',
      role: 'Table Topics Speech',
      rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
    });
  });

  it('keeps an unmatched role as written, with no rules, and counts it (#91 AC-2)', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    let summary;

    act(() => {
      summary = result.current.importBulkSpeakers('Alex (Table Topics)\nAna (Coffee Break)\nBob\nSam (Ice Breaker)');
    });

    expect(summary).toEqual({ count: 4, needsRole: 3 });
    const [alex, ana, bob, sam] = result.current.agenda;
    expect(alex).toEqual(expect.objectContaining({ name: 'Alex', role: 'Table Topics' }));
    expect(alex).not.toHaveProperty('rules');
    expect(ana).toMatchObject({ name: 'Ana', role: 'Coffee Break' });
    expect(ana).not.toHaveProperty('rules');
    expect(bob).toMatchObject({ name: 'Bob', role: '' });
    expect(sam).toMatchObject({ name: 'Sam', role: 'Ice Breaker', rules: { green: 240, yellow: 300, red: 360 } });
    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', expect.objectContaining({ needs_role_count: 3 }));
  });

  it('does not match a built-in role the user removed (#91 AC-3)', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.removeRoleRules('Ice Breaker');
    });
    let summary;
    act(() => {
      summary = result.current.importBulkSpeakers('Sam (Ice Breaker)');
    });

    expect(summary).toEqual({ count: 1, needsRole: 1 });
    expect(result.current.agenda[0]).toMatchObject({ name: 'Sam', role: 'Ice Breaker' });
    expect(result.current.agenda[0]).not.toHaveProperty('rules');
  });
});

describe('addRoleRules: a built-in role the user had removed (#241)', () => {
  it('comes back for good, in its own place', () => {
    const rules = { green: 200, yellow: 260, red: 320, graceAfterRed: 30 };
    const first = renderHook(() => useTimer(), { wrapper });
    const order = first.result.current.roleOptions;
    act(() => first.result.current.removeRoleRules('Ice Breaker'));
    expect(first.result.current.roleOptions).not.toContain('Ice Breaker');
    act(() => first.result.current.addRoleRules('Ice Breaker', rules));
    expect(first.result.current.roleOptions).toEqual(order);
    first.unmount();

    // The next open reads the saved list.
    const second = renderHook(() => useTimer(), { wrapper });
    expect(second.result.current.roleOptions).toEqual(order);
    expect(second.result.current.roleRules['Ice Breaker']).toEqual(rules);
  });
});

describe('importAgendaText: a table of roles and the roles the user has', () => {
  // The Toastmaster is a role the timer does not time. No default role is
  // named as this agenda names its roles.
  const AGENDA = [
    'Toastmaster\tRachel Adams',
    'Grammarian\tPriya Sharma',
    '1st Speaker\tSarah Chen',
    '1st Evaluator\tEmily Brown',
    'General Evaluator\tMichael Lee',
    'Ah Counter\tJordan Blake',
    'Joke Master\tSam Lee',
  ].join('\n');

  it('reads every row and maps none onto a default role: a role is matched by its own name', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    let summary;

    act(() => {
      summary = result.current.importAgendaText(AGENDA);
    });

    // Six rows that each ask for a role, and the Toastmaster's left out.
    expect(summary).toEqual({ count: 6, needsRole: 6, leftOut: 1 });
    expect(result.current.agenda.map((item) => [item.name, item.role, item.rules])).toEqual([
      ['Priya Sharma', 'Grammarian', undefined],
      ['Sarah Chen', '1st Speaker', undefined],
      ['Emily Brown', '1st Evaluator', undefined],
      ['Michael Lee', 'General Evaluator', undefined],
      ['Jordan Blake', 'Ah Counter', undefined],
      ['Sam Lee', 'Joke Master', undefined],
    ]);
    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
      import_type: 'bulk',
      items_count: 6,
      custom_role_count: 0,
      needs_role_count: 6,
      left_out_count: 1,
    });
  });

  it("puts a row on the user's role of that name, with its rules, however either is spelt", () => {
    const grammarian = { green: 15, yellow: 30, red: 45, graceAfterRed: 10 };
    const jokeMaster = { green: 60, yellow: 90, red: 120, graceAfterRed: 15 };
    const toastmaster = { green: 120, yellow: 150, red: 180, graceAfterRed: 30 };
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.addRoleRules('GRAMMARIAN', grammarian);
    });
    act(() => {
      result.current.addRoleRules('joke-master', jokeMaster);
    });
    act(() => {
      result.current.addRoleRules('Toastmaster', toastmaster);
    });
    let summary;
    act(() => {
      summary = result.current.importAgendaText(AGENDA);
    });

    // With a role of that name, the Toastmaster is timed like anyone else.
    expect(summary).toEqual({ count: 7, needsRole: 4, leftOut: 0 });
    const row = Object.fromEntries(result.current.agenda.map((item) => [item.name, item]));
    expect(row['Rachel Adams']).toMatchObject({ role: 'Toastmaster', rules: toastmaster });
    expect(row['Priya Sharma']).toMatchObject({ role: 'GRAMMARIAN', rules: grammarian });
    expect(row['Sam Lee']).toMatchObject({ role: 'joke-master', rules: jokeMaster });
    // No role of theirs is called "Ah Counter" or "1st Speaker": those rows ask.
    expect([row['Jordan Blake'].role, row['Jordan Blake'].rules]).toEqual(['Ah Counter', undefined]);
    expect([row['Sarah Chen'].role, row['Sarah Chen'].rules]).toEqual(['1st Speaker', undefined]);
    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
      import_type: 'bulk',
      items_count: 7,
      custom_role_count: 3,
      needs_role_count: 4,
      left_out_count: 0,
    });
  });

  it("keeps a row in the agenda's words, with no rules, when the user has no role for it", () => {
    // Every built-in removed in Edit Rules, and two roles of the club's own.
    const grammarian = { green: 15, yellow: 30, red: 45, graceAfterRed: 10 };
    localStorage.setItem('toastmaster_hidden_builtin_roles', JSON.stringify(Object.keys(DEFAULT_ROLE_RULES)));
    localStorage.setItem(
      'toastmaster_role_rules',
      JSON.stringify({ Grammarian: grammarian, '1min Role': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 } })
    );
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Grammarian', '1min Role']));
    const { result } = renderHook(() => useTimer(), { wrapper });
    let summary;

    act(() => {
      summary = result.current.importAgendaText(AGENDA);
    });

    expect(summary).toEqual({ count: 6, needsRole: 5, leftOut: 1 });
    // A row with no role has no rules, and the Agenda tab asks (#91).
    expect(result.current.agenda.map((item) => [item.name, item.role, item.rules])).toEqual([
      ['Priya Sharma', 'Grammarian', grammarian],
      ['Sarah Chen', '1st Speaker', undefined],
      ['Emily Brown', '1st Evaluator', undefined],
      ['Michael Lee', 'General Evaluator', undefined],
      ['Jordan Blake', 'Ah Counter', undefined],
      ['Sam Lee', 'Joke Master', undefined],
    ]);
    expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
      import_type: 'bulk',
      items_count: 6,
      custom_role_count: 1,
      needs_role_count: 5,
      left_out_count: 1,
    });
  });

  it('reads the roles the same way whatever sets them apart from the names', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    let summary;

    act(() => {
      summary = result.current.importAgendaText('Priya Sharma (ICEBREAKER)\nSarah Chen - Standard Speech\nspeech-evaluation: Emily Brown\nRachel Adams (Toastmaster)');
    });

    expect(summary).toEqual({ count: 3, needsRole: 0, leftOut: 1 });
    expect(result.current.agenda.map((item) => [item.name, item.role, item.rules])).toEqual([
      ['Priya Sharma', 'Ice Breaker', DEFAULT_ROLE_RULES['Ice Breaker']],
      ['Sarah Chen', 'Standard Speech', DEFAULT_ROLE_RULES['Standard Speech']],
      ['Emily Brown', 'Speech Evaluation', DEFAULT_ROLE_RULES['Speech Evaluation']],
    ]);
  });

  it('adds nothing for a text it cannot tell the rows of', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    let summary;

    act(() => {
      summary = result.current.importAgendaText('6:30 PM  Call to order\n6:40 PM  Speech 1: "My Journey" by John Smith');
    });

    expect(summary).toEqual({ count: 0, needsRole: 0, leftOut: 0 });
    expect(result.current.agenda).toEqual([]);
    expect(trackEvent).not.toHaveBeenCalledWith('agenda_imported', expect.anything());
  });
});

describe('resetTimer', () => {
  it('leaves the video alone with skipVideo, whatever is on it', () => {
    // How the RESET button gets a stripped tile: LiveTab clears both pipelines
    // itself, outside the overlay queue. A push or a removal from here as well
    // would race that clear — and in camera mode the loser is a confirmation
    // dialog for a background that has already gone.
    isOverlayActive.mockReturnValue(true);
    const { result } = renderHook(() => ({ ...useTimer(), ...useTimerTick() }), { wrapper });

    act(() => {
      result.current.resetTimer({ skipVideo: true });
    });

    expect(applyOverlay).not.toHaveBeenCalled();
    expect(removeOverlay).not.toHaveBeenCalled();
    expect(result.current.elapsedTime).toBe(0);
    expect(result.current.currentStatus).toBe('blue');
  });

  it('still returns the card to blue without the option', () => {
    // Every other caller — a speaker change, a role change — keeps the old
    // behavior: reveal-when-idle is off by default, so the color stays up.
    isOverlayActive.mockReturnValue(true);
    const { result } = renderHook(() => useTimer(), { wrapper });

    act(() => {
      result.current.resetTimer();
    });

    expect(applyOverlay).toHaveBeenCalledWith('/backgrounds/blue.png');
    expect(removeOverlay).not.toHaveBeenCalled();
  });
});

describe('the card never changes before its threshold', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the color through 0.95 s of a 1 s threshold, then tags the change as a threshold', () => {
    // Rounding to the nearest tenth turned 0.95 s into 1.0 and flipped the card
    // up to 50 ms early. Rounded down, the color and the label both change on
    // the first frame at or after the true second.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    getBackgroundUrl.mockImplementation((color) => `/backgrounds/${color}.png`);
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Custom', rules: { green: 1, yellow: 2, red: 3 } });
    });
    act(() => { result.current.timer.startTimer(); });
    // START pushes the opening color with no meta: it is not a threshold.
    expect(applyOverlay).toHaveBeenLastCalledWith('/backgrounds/blue.png');

    // Frames are 16 ms apart, so at least two land between 0.95 s and 0.99 s.
    act(() => { vi.advanceTimersByTime(990); });
    expect(result.current.tick.elapsedTime).toBe(0.9);
    expect(result.current.tick.currentStatus).toBe('blue');
    expect(applyOverlay).not.toHaveBeenCalledWith('/backgrounds/green.png', expect.anything());

    act(() => { vi.advanceTimersByTime(30); });
    expect(result.current.tick.elapsedTime).toBe(1);
    expect(result.current.tick.currentStatus).toBe('green');
    expect(applyOverlay).toHaveBeenLastCalledWith('/backgrounds/green.png', {
      trigger: 'threshold',
      status: 'green',
      detectLagMs: expect.any(Number),
      detectedAt: expect.any(Number),
    });
    const { detectLagMs, detectedAt } = applyOverlay.mock.lastCall[1];
    // Wall-clock, for lining the event up with a screen recording.
    expect(detectedAt).toBeLessThanOrEqual(Date.now());
    expect(detectedAt).toBeGreaterThan(Date.now() - 30);
    // Noticed on the first frame past the second: never early, and no later
    // than one frame.
    expect(detectLagMs).toBeGreaterThanOrEqual(0);
    expect(detectLagMs).toBeLessThanOrEqual(16);
  });

  it('restores a speech saved at 59.95 s as 59.9 s, still short of a 60 s threshold', () => {
    const now = 1_000_000;
    localStorage.setItem('toastmaster_timer_session', JSON.stringify({
      speaker: { name: 'Bea', role: 'Custom', rules: { green: 60, yellow: 90, red: 120 } },
      activeSpeakerId: null,
      running: true,
      baseElapsed: 0,
      startedAt: now - 59950,
      savedAt: now,
    }));

    const restored = restoreTimerSession([], now);

    expect(restored.elapsed).toBe(59.9);
    expect(restored.status).toBe('blue');
  });
});

describe('while Zoom covers the app (Chat, Participants)', () => {
  // A covered page gets no animation frames at all, but its timers go on. Zoom
  // for Mac, 6.5 minutes covered: no frame, and a 250 ms timer never late.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    getBackgroundUrl.mockImplementation((color) => `/backgrounds/${color}.png`);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function startSpeech() {
    const view = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => {
      view.result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Custom', rules: { green: 2, yellow: 4, red: 6 } });
    });
    act(() => { view.result.current.timer.startTimer(); });
    return view;
  }

  const thresholdPushes = () => applyOverlay.mock.calls.filter(([, meta]) => meta?.trigger === 'threshold');

  it('sends each color once, within half a second of its time and never early', () => {
    startSpeech();
    const step = (ms) => act(() => { vi.advanceTimersByTime(ms); });

    step(1900);
    expect(thresholdPushes()).toHaveLength(0);
    step(600); // 2.5 s
    expect(thresholdPushes().map(([url]) => url)).toEqual(['/backgrounds/green.png']);
    step(2000); // 4.5 s
    step(2000); // 6.5 s
    expect(thresholdPushes().map(([url]) => url))
      .toEqual(['/backgrounds/green.png', '/backgrounds/yellow.png', '/backgrounds/red.png']);
    for (const [, meta] of thresholdPushes()) {
      expect(meta.detectLagMs).toBeGreaterThanOrEqual(0);
      expect(meta.detectLagMs).toBeLessThanOrEqual(500);
    }
  });

  it('keeps the time on the video going, every second', () => {
    startSpeech();
    setOverlayTimeLabel.mockClear();

    act(() => { vi.advanceTimersByTime(5400); });

    expect([...new Set(setOverlayTimeLabel.mock.calls.map(([label]) => label))])
      .toEqual(['00:00', '00:01', '00:02', '00:03', '00:04', '00:05']);
  });

  it('sends nothing more once the speech is stopped', () => {
    const { result } = startSpeech();
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { result.current.timer.stopTimer(); });
    vi.clearAllMocks();

    act(() => { vi.advanceTimersByTime(10000); });

    expect(setOverlayTimeLabel).not.toHaveBeenCalled();
    expect(applyOverlay).not.toHaveBeenCalled();
  });
});

describe('Take a Break and the agenda', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('an ad-hoc break consumes no agenda slot, and the agenda still advances after it', () => {
    // Real timers cannot drive the rAF tick in a test; fake ones can, and the
    // finish flow refuses to record a session that never accumulated time.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });

    let aliceId;
    act(() => {
      aliceId = result.current.timer.addToAgenda({ name: 'Alice', role: 'Standard Speech' }, { activate: true });
    });
    // Agenda ids come from Date.now(), which fake timers freeze; step past it
    // so Bob does not collide with Alice.
    act(() => { vi.advanceTimersByTime(10); });
    let bobId;
    act(() => {
      bobId = result.current.timer.addToAgenda({ name: 'Bob', role: 'Standard Speech' });
    });

    // What the Live tab does when the organizer switches the role to Take a
    // Break while Alice is loaded: the break replaces her as the current
    // session and detaches from her agenda slot.
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: '', role: BREAK_ROLE, rules: deriveBreakRules(180) });
      result.current.timer.clearActiveSpeaker();
    });

    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.tick.elapsedTime).toBeGreaterThan(0);
    act(() => { result.current.timer.finishCurrentSpeech(); });

    // The break went to the report, judgment-free...
    expect(result.current.timer.reports.at(-1)).toMatchObject({
      role: BREAK_ROLE,
      disqualified: false,
      comments: '',
    });
    // ...but nobody's slot was consumed by it.
    expect(result.current.timer.agenda.find((i) => i.id === aliceId).completed).toBe(false);
    expect(result.current.timer.agenda.find((i) => i.id === bobId).completed).toBe(false);

    // And the break blocks nothing afterwards: Alice loads, speaks, and
    // completes her slot exactly as if the break had never happened.
    act(() => { result.current.timer.loadSpeakerFromAgenda(aliceId); });
    expect(result.current.timer.activeSpeakerId).toBe(aliceId);
    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => { result.current.timer.finishCurrentSpeech(); });
    expect(result.current.timer.agenda.find((i) => i.id === aliceId).completed).toBe(true);
    expect(result.current.timer.agenda.find((i) => i.id === bobId).completed).toBe(false);
  });
});

describe('the speaker the timer sits on once a speech is over', () => {
  // Real timers cannot drive the rAF tick, and the finish flow refuses to
  // record a session that never accumulated time.
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function speak(result, ms = 2000) {
    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(ms); });
    act(() => { result.current.timer.finishCurrentSpeech(); });
  }

  it('FINISH counts the speech without naming the speaker', () => {
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Table Topics Speech' });
    });

    speak(result);

    const [, props] = trackEvent.mock.calls.find(([name]) => name === 'speech_finished');
    expect(props).toEqual({ role: 'Table Topics Speech', duration: 2, final_status: 'blue' });
  });

  it('FINISH asks for the video back as a timed FINISH, and a speaker change does not', () => {
    // card_reset_applied times only what a button asked for; resetTimer also
    // runs on every speaker and role change, which must stay untimed.
    localStorage.setItem('toastmaster_reveal_face_when_idle', 'true');
    isOverlayActive.mockReturnValue(true);
    try {
      const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
      act(() => {
        result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Table Topics Speech' });
      });
      expect(removeOverlay).toHaveBeenLastCalledWith();

      speak(result);

      expect(removeOverlay).toHaveBeenCalledWith({ trigger: 'finish' });
    } finally {
      localStorage.removeItem('toastmaster_reveal_face_when_idle');
      isOverlayActive.mockReturnValue(false);
    }
  });

  it('FINISH with reveals off times the card going back to blue', () => {
    isOverlayActive.mockReturnValue(true);
    try {
      const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
      act(() => {
        result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Table Topics Speech' });
      });
      expect(applyOverlay).toHaveBeenLastCalledWith('/backgrounds/blue.png');

      speak(result);

      expect(applyOverlay).toHaveBeenCalledWith('/backgrounds/blue.png', { trigger: 'finish' });
    } finally {
      isOverlayActive.mockReturnValue(false);
    }
  });

  it('FINISH keeps the role and drops the name, so nobody is timed twice', () => {
    // The Live tab seeds its name field from this speaker when it remounts
    // after a tab switch. A name left here put Ann back on the card, and the
    // next START timed her again under her name: a second report row.
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: 'Ann', role: 'Table Topics Speech' });
    });

    speak(result);

    expect(result.current.timer.reports.at(-1)).toMatchObject({ name: 'Ann', role: 'Table Topics Speech' });
    expect(result.current.timer.currentSpeaker).toEqual({
      name: '',
      role: 'Table Topics Speech',
      rules: DEFAULT_ROLE_RULES['Table Topics Speech'],
    });

    // The next START is somebody new, not Ann a second time.
    speak(result);
    expect(result.current.timer.reports.map((r) => r.name)).toEqual(['Ann', '']);
  });

  it('FINISH on an agenda speaker clears the name and the agenda link', () => {
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    let aliceId;
    act(() => {
      aliceId = result.current.timer.addToAgenda({ name: 'Alice', role: 'Ice Breaker' }, { activate: true });
    });

    speak(result);

    expect(result.current.timer.agenda.find((i) => i.id === aliceId).completed).toBe(true);
    expect(result.current.timer.activeSpeakerId).toBeNull();
    expect(result.current.timer.currentSpeaker).toMatchObject({ name: '', role: 'Ice Breaker' });
  });

  it('a next agenda speaker loaded straight after FINISH is the one left on the timer', () => {
    // What the Live tab does on FINISH: finishCurrentSpeech, then load the
    // next uncompleted row. The clear must not win over the load.
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => {
      result.current.timer.addToAgenda({ name: 'Alice', role: 'Standard Speech' }, { activate: true });
    });
    act(() => { vi.advanceTimersByTime(10); });
    let bobId;
    act(() => {
      bobId = result.current.timer.addToAgenda({ name: 'Bob', role: 'Ice Breaker' });
    });

    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => {
      result.current.timer.finishCurrentSpeech();
      result.current.timer.loadSpeakerFromAgenda(bobId);
    });

    expect(result.current.timer.activeSpeakerId).toBe(bobId);
    expect(result.current.timer.currentSpeaker).toMatchObject({ name: 'Bob', role: 'Ice Breaker' });
  });

  it('FINISH keeps the rules a Custom speaker typed and the length a break was given', () => {
    const custom = { green: 5, yellow: 10, red: 15, graceAfterRed: 5 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });

    act(() => { result.current.timer.setTimesByHand(custom); });
    act(() => { result.current.timer.setCurrentSpeaker({ name: 'Cy', role: 'Custom', rules: custom }); });
    speak(result);
    expect(result.current.timer.currentSpeaker).toEqual({ name: '', role: 'Custom', rules: custom });

    act(() => { result.current.timer.setCurrentSpeaker({ name: '', role: BREAK_ROLE, rules: deriveBreakRules(180) }); });
    speak(result);
    expect(result.current.timer.currentSpeaker).toEqual({ name: '', role: BREAK_ROLE, rules: deriveBreakRules(180) });
  });

  it('an idle speaker follows a rules edit; a speech under way or paused keeps its own', () => {
    // START looks the role's rules up again, so the copy an idle speaker
    // carries is only ever shown. Shown stale after an edit, the idle card
    // read the old times right up to the press.
    const edited = { green: 240, yellow: 270, red: 300, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => { result.current.timer.setCurrentSpeaker({ name: 'Dee', role: 'Standard Speech' }); });
    speak(result);

    act(() => { result.current.timer.updateRoleRules('Standard Speech', edited); });
    expect(result.current.timer.currentSpeaker.rules).toEqual(edited);

    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { result.current.timer.updateRoleRules('Standard Speech', DEFAULT_ROLE_RULES['Standard Speech']); });
    expect(result.current.timer.currentSpeaker.rules).toEqual(edited);

    act(() => { result.current.timer.stopTimer(); });
    act(() => { result.current.timer.updateRoleRules('Standard Speech', { green: 60, yellow: 90, red: 120 }); });
    expect(result.current.timer.currentSpeaker.rules).toEqual(edited);

    // Once that speech is over, the idle speaker picks up the latest edit.
    act(() => { result.current.timer.finishCurrentSpeech(); });
    expect(result.current.timer.currentSpeaker).toEqual({
      name: '',
      role: 'Standard Speech',
      rules: { green: 60, yellow: 90, red: 120 },
    });
  });

  it('an agenda speaker loaded after a rules edit gets the edited rules, not the copy on their row (#379)', () => {
    const edited = { green: 240, yellow: 270, red: 300, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    let id;
    act(() => { id = result.current.timer.addToAgenda({ name: 'Alice', role: 'Standard Speech' }); });
    act(() => { result.current.timer.updateRoleRules('Standard Speech', edited); });
    act(() => { result.current.timer.loadSpeakerFromAgenda(id); });
    expect(result.current.timer.currentSpeaker).toMatchObject({ name: 'Alice', rules: edited });
  });

  it.each([
    ['a paste', (timer) => timer.importAgendaText('Alice (Custom)\nBob (Standard Speech)')],
    ['an AI read', (timer) => timer.importAgendaItems([{ name: 'Alice', role: 'Custom' }])],
  ])('a Custom speaker from %s follows an edit of the saved times: nobody set others by hand (#379)', (_, importRows) => {
    const edited = { green: 20, yellow: 50, red: 70, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    act(() => { importRows(result.current.timer); });
    act(() => { result.current.timer.updateRoleRules('Custom', edited); });
    act(() => { result.current.timer.loadSpeakerFromAgenda(result.current.timer.agenda[0].id); });
    expect(result.current.timer.currentSpeaker).toMatchObject({ name: 'Alice', role: 'Custom', rules: edited });
  });

  it.each([
    ['a role at its saved rules', { name: 'Alice', role: 'Ice Breaker' }, null],
    ['Custom at the saved times', { name: 'Alice', role: 'Custom' }, null],
    ['Custom with times set by hand on the timer', { name: 'Alice', role: 'Custom' }, { green: 15, yellow: 30, red: 45, graceAfterRed: 15 }],
  ])('a new name from the Agenda tab leaves the times of a speech under way: %s (#379)', (_, speaker, byHand) => {
    const edited = { green: 90, yellow: 120, red: 150, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    let id;
    act(() => { id = result.current.timer.addToAgenda(speaker, { activate: true }); });
    if (byHand) act(() => { result.current.timer.setCurrentSpeaker({ ...speaker, rules: byHand }); });
    const started = result.current.timer.currentSpeaker.rules;
    act(() => { result.current.timer.startTimer(); });
    act(() => { result.current.timer.updateRoleRules(speaker.role, edited); });

    // The form sends the times it shows for Custom, which are the edited ones now.
    act(() => { result.current.timer.updateAgendaItem(id, { ...speaker, name: 'Alicia', ...(speaker.role === 'Custom' && { rules: edited }) }); });
    expect(result.current.timer.agenda[0].name).toBe('Alicia');
    expect(result.current.timer.currentSpeaker).toMatchObject({ name: 'Alicia', rules: started });

    // New times are meant for the speech under way too.
    const longer = { green: 200, yellow: 220, red: 240, graceAfterRed: 30 };
    act(() => { result.current.timer.updateAgendaItem(id, { name: 'Alicia', role: 'Custom', rules: longer }); });
    expect(result.current.timer.currentSpeaker).toMatchObject({ role: 'Custom', rules: longer });
    expect(result.current.tick.isRunning).toBe(true);
  });

  it('a Custom row with times of its own keeps them on the clock, even if they are the saved ones when it is loaded (#379)', () => {
    const own = { id: 'c', name: 'Cy', role: 'Custom', rules: DEFAULT_ROLE_RULES.Custom, completed: false };
    localStorage.setItem('toastmaster_agenda', JSON.stringify([own, { ...own, id: 'd', name: 'Dee', savedTimes: true }]));
    const edited = { green: 90, yellow: 120, red: 150, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    for (const [id, saved, now] of [['c', edited, own.rules], ['d', own.rules, own.rules], ['d', edited, edited]]) {
      act(() => { result.current.timer.loadSpeakerFromAgenda(id); });
      act(() => { result.current.timer.updateRoleRules('Custom', saved); });
      expect(result.current.timer.currentSpeaker.rules).toEqual(now);
      // Picked again, the row says the same.
      act(() => { result.current.timer.loadSpeakerFromAgenda(id); });
      expect(result.current.timer.currentSpeaker.rules).toEqual(now);
      act(() => { result.current.timer.updateRoleRules('Custom', own.rules); });
    }
  });

  it('releaseSpeaker (RESET) drops the name and the agenda link, and takes rules edited during a pause', () => {
    // RESET from a pause changes nothing the idle effect watches, so the
    // rules edited during that pause come in here or not at all.
    const edited = { green: 240, yellow: 270, red: 300, graceAfterRed: 30 };
    const { result } = renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
    let aliceId;
    act(() => {
      aliceId = result.current.timer.addToAgenda({ name: 'Alice', role: 'Standard Speech' }, { activate: true });
    });
    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => { result.current.timer.stopTimer(); });
    act(() => { result.current.timer.updateRoleRules('Standard Speech', edited); });
    expect(result.current.timer.currentSpeaker.rules).not.toEqual(edited);

    act(() => {
      result.current.timer.resetTimer({ skipVideo: true });
      result.current.timer.releaseSpeaker();
    });

    expect(result.current.timer.activeSpeakerId).toBeNull();
    expect(result.current.timer.currentSpeaker).toEqual({ name: '', role: 'Standard Speech', rules: edited });
    expect(result.current.timer.agenda.find((i) => i.id === aliceId).completed).toBe(false);
  });
});

describe('surviving a webview teardown', () => {
  // Zoom kills the webview when the app is closed; a remount is what the app
  // sees when it is reopened. Fake timers make Date.now deterministic, which is
  // what the saved start timestamp is measured against.
  const FAKE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'];
  // Just over one fake animation frame past a mark, and well short of the
  // next tenth, so the rounded-down clock reads the mark exactly.
  const FRAME_PAST = (ms) => ms + 20;

  afterEach(() => {
    vi.useRealTimers();
  });

  function mount() {
    return renderHook(() => ({ timer: useTimer(), tick: useTimerTick() }), { wrapper });
  }

  it('boots idle and pushes nothing when no session was saved', () => {
    // The baseline every other behavior here rests on: a normal start of the
    // app is exactly as it was — no overlay, no readout, no toast.
    const { result } = mount();

    expect(result.current.tick.isRunning).toBe(false);
    expect(result.current.tick.elapsedTime).toBe(0);
    expect(result.current.timer.currentSpeaker).toBeNull();
    expect(applyOverlay).not.toHaveBeenCalled();
    expect(setOverlayTimeLabel).not.toHaveBeenCalled();
    expect(localStorage.getItem('toastmaster_timer_session')).toBeNull();
  });

  it('a running speech picks up at the wall-clock elapsed after a remount', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    let id;
    act(() => {
      id = first.result.current.timer.addToAgenda({ name: 'Alice', role: 'Standard Speech' }, { activate: true });
    });
    act(() => { first.result.current.timer.startTimer(); });
    // A frame past each mark: elapsed time rounds down, so the clock reads a
    // whole second only once a frame (16 ms apart here) lands after it.
    act(() => { vi.advanceTimersByTime(FRAME_PAST(3000)); });
    expect(first.result.current.tick.elapsedTime).toBeCloseTo(3, 1);
    first.unmount();
    vi.clearAllMocks();

    // Closed for five seconds — the clock kept going without us.
    act(() => { vi.advanceTimersByTime(5000); });
    const second = mount();

    expect(second.result.current.tick.isRunning).toBe(true);
    expect(second.result.current.tick.elapsedTime).toBeCloseTo(8, 1);
    expect(second.result.current.timer.currentSpeaker).toMatchObject({ name: 'Alice', role: 'Standard Speech' });
    expect(second.result.current.timer.activeSpeakerId).toBe(id);
    // The tile is repainted: a fresh webview has pushed nothing yet.
    expect(setOverlayTimeLabel).toHaveBeenCalledWith('00:08');
    expect(applyOverlay).toHaveBeenCalledTimes(1);

    // And it keeps ticking from there rather than from zero.
    act(() => { vi.advanceTimersByTime(FRAME_PAST(2000)); });
    expect(second.result.current.tick.elapsedTime).toBeCloseTo(10, 1);
  });

  it('restores the color a threshold crossed while the app was closed', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    act(() => {
      first.result.current.timer.setCurrentSpeaker({ name: 'Bo', role: 'Custom', rules: { green: 5, yellow: 10, red: 15 } });
    });
    act(() => { first.result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(first.result.current.tick.currentStatus).toBe('blue');
    first.unmount();
    vi.clearAllMocks();
    getBackgroundUrl.mockImplementation((color) => `/backgrounds/${color}.png`);

    act(() => { vi.advanceTimersByTime(11000); });
    const second = mount();

    expect(second.result.current.tick.currentStatus).toBe('yellow');
    expect(applyOverlay).toHaveBeenCalledWith('/backgrounds/yellow.png');
  });

  it('a paused speech comes back paused at the same elapsed', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    act(() => {
      first.result.current.timer.setCurrentSpeaker({ name: 'Cy', role: 'Standard Speech' });
    });
    act(() => { first.result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(FRAME_PAST(4000)); });
    act(() => { first.result.current.timer.stopTimer(); });
    first.unmount();

    // Time passing while paused is not speaking time.
    act(() => { vi.advanceTimersByTime(60000); });
    const second = mount();

    expect(second.result.current.tick.isRunning).toBe(false);
    expect(second.result.current.tick.elapsedTime).toBeCloseTo(4, 1);
    // Continue carries on from four, not from zero.
    act(() => { second.result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(FRAME_PAST(1000)); });
    expect(second.result.current.tick.elapsedTime).toBeCloseTo(5, 1);
  });

  it('finishing, resetting, or changing speaker leaves nothing to restore', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const key = 'toastmaster_timer_session';
    const { result, unmount } = mount();
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: 'Di', role: 'Standard Speech' });
    });

    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    expect(localStorage.getItem(key)).not.toBeNull();
    act(() => { result.current.timer.finishCurrentSpeech(); });
    expect(localStorage.getItem(key)).toBeNull();

    // A paused speech being reset is the case the persistence effect cannot
    // see on its own: isRunning was already false.
    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => { result.current.timer.stopTimer(); });
    expect(localStorage.getItem(key)).not.toBeNull();
    act(() => { result.current.timer.resetTimer({ skipVideo: true }); });
    expect(localStorage.getItem(key)).toBeNull();

    // Picking another speaker resets the timer, and the record with it.
    act(() => { result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => {
      result.current.timer.setCurrentSpeaker({ name: 'Ed', role: 'Standard Speech' });
    });
    expect(localStorage.getItem(key)).toBeNull();

    unmount();
    const fresh = mount();
    expect(fresh.result.current.tick.elapsedTime).toBe(0);
    expect(fresh.result.current.timer.currentSpeaker).toBeNull();
  });

  it('a name corrected mid-speech is the name that comes back', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    act(() => {
      first.result.current.timer.setCurrentSpeaker({ name: 'Jon', role: 'Standard Speech' });
    });
    act(() => { first.result.current.timer.startTimer(); });
    act(() => { first.result.current.timer.updateSpeakerName('Jonathan'); });
    first.unmount();

    const second = mount();
    expect(second.result.current.timer.currentSpeaker?.name).toBe('Jonathan');
  });

  it('ignores a session left over from an earlier meeting', () => {
    // Without this, yesterday's forgotten timer would boot the app straight
    // into a red card on the organizer's face.
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    act(() => {
      first.result.current.timer.setCurrentSpeaker({ name: 'Old', role: 'Standard Speech' });
    });
    act(() => { first.result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(1000); });
    first.unmount();
    vi.clearAllMocks();

    act(() => { vi.advanceTimersByTime(2 * 60 * 60 * 1000); });
    const second = mount();

    expect(second.result.current.tick.isRunning).toBe(false);
    expect(second.result.current.tick.elapsedTime).toBe(0);
    expect(second.result.current.timer.currentSpeaker).toBeNull();
    expect(applyOverlay).not.toHaveBeenCalled();
  });

  it('drops the agenda link when that item is gone, but keeps the speech', () => {
    vi.useFakeTimers({ toFake: FAKE });
    const first = mount();
    let id;
    act(() => {
      id = first.result.current.timer.addToAgenda({ name: 'Gone', role: 'Standard Speech' }, { activate: true });
    });
    act(() => { first.result.current.timer.startTimer(); });
    act(() => { vi.advanceTimersByTime(1000); });
    first.unmount();
    // The agenda changed underneath the saved link — another device, say.
    localStorage.removeItem('toastmaster_agenda');

    const second = mount();
    expect(second.result.current.tick.isRunning).toBe(true);
    expect(second.result.current.timer.currentSpeaker?.name).toBe('Gone');
    expect(second.result.current.timer.activeSpeakerId).toBeNull();
    expect(id).toBeDefined();
  });

  it('ignores a malformed record', () => {
    localStorage.setItem('toastmaster_timer_session', '{"running":true,"speaker":{}}');
    const { result } = mount();
    expect(result.current.tick.isRunning).toBe(false);
    expect(result.current.timer.currentSpeaker).toBeNull();
    expect(applyOverlay).not.toHaveBeenCalled();
  });
});

// #168: a speaker added on the spot goes right after the loaded row (AC-1), or at
// the end when told to (AC-2). `insertAfter` is an agenda id; without it the add
// appends, which is what the Agenda tab's form and the imports rely on.
describe('addToAgenda with insertAfter (#168)', () => {
  const SEED = [
    { id: 'a', name: 'Ana', role: 'Standard Speech', rules: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 }, completed: false },
    { id: 'b', name: 'Jordan', role: 'Ice Breaker', rules: { green: 240, yellow: 300, red: 360, graceAfterRed: 30 }, completed: false },
    { id: 'c', name: 'Cole', role: 'Standard Speech', rules: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 }, completed: false },
  ];
  const TABLE_TOPICS = { green: 60, yellow: 90, red: 120, graceAfterRed: 30 };
  const names = (agenda) => agenda.map((item) => item.name);

  beforeEach(() => {
    localStorage.setItem('toastmaster_agenda', JSON.stringify(SEED));
  });

  it('AC-1: inserts right after the given row, with its role\'s rules; without it, appends', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });

    let id;
    act(() => {
      id = result.current.addToAgenda({ name: 'Dana', role: 'Table Topics Speech' }, { insertAfter: 'b' });
    });
    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole']);
    expect(result.current.agenda[2]).toMatchObject({ id, name: 'Dana', role: 'Table Topics Speech', rules: TABLE_TOPICS, completed: false });

    act(() => {
      result.current.addToAgenda({ name: 'Eve', role: 'Standard Speech' });
    });
    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole', 'Eve']);
  });

  it('AC-1: with activate, the inserted speaker is the one on the timer, under their own rules', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    act(() => {
      result.current.loadSpeakerFromAgenda('b');
    });

    let id;
    act(() => {
      id = result.current.addToAgenda({ name: 'Dana', role: 'Table Topics Speech' }, { insertAfter: 'b', activate: true });
    });

    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole']);
    expect(result.current.activeSpeakerId).toBe(id);
    expect(result.current.currentSpeaker).toMatchObject({ name: 'Dana', role: 'Table Topics Speech', rules: TABLE_TOPICS });
  });

  it('AC-13: without activate, the speaker on the timer stays exactly as they were', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    act(() => {
      result.current.loadSpeakerFromAgenda('b');
    });

    act(() => {
      result.current.addToAgenda({ name: 'Dana', role: 'Table Topics Speech' }, { insertAfter: 'b' });
    });

    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole']);
    expect(result.current.activeSpeakerId).toBe('b');
    expect(result.current.currentSpeaker).toMatchObject({ name: 'Jordan', role: 'Ice Breaker' });
  });

  it('appends when the row to go after is no longer on the agenda', () => {
    const { result } = renderHook(() => useTimer(), { wrapper });
    act(() => {
      result.current.addToAgenda({ name: 'Dana', role: 'Table Topics Speech' }, { insertAfter: 'gone' });
    });
    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Cole', 'Dana']);
  });
});
