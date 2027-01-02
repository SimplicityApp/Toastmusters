import { renderHook, act } from '@testing-library/react';
import { ToastProvider } from './ToastContext';
import { TimerProvider, useTimer, useTimerTick } from './TimerContext';
import { setPageBackgroundFromStatus } from '../utils/pageBackground';
import { trackEvent } from '../utils/posthog';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';

// Convenience hook for tests: merges both contexts into one object so all
// existing test assertions continue to work without modification.
function useAllTimer() {
  return { ...useTimer(), ...useTimerTick() };
}

function wrapper({ children }) {
  return (
    <ToastProvider>
      <TimerProvider>{children}</TimerProvider>
    </ToastProvider>
  );
}

// Speaker with Short Roles rules for concise timing tests
const SHORT_ROLES_SPEAKER = {
  name: 'Alice',
  role: 'Short Roles',
  rules: { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
};

describe('TimerContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // Initial state
  // ---------------------------------------------------------------------------
  describe('initial state', () => {
    it('has correct default values', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      expect(result.current.isRunning).toBe(false);
      expect(result.current.elapsedTime).toBe(0);
      expect(result.current.currentStatus).toBe('blue');
      expect(result.current.currentSpeaker).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // startTimer
  // ---------------------------------------------------------------------------
  describe('startTimer', () => {
    it('does NOT start when currentSpeaker is null (no rules)', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.startTimer();
      });

      expect(result.current.isRunning).toBe(false);
    });

    it('starts when a speaker with rules is set', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      expect(result.current.isRunning).toBe(true);
    });

    it('calls setPageBackgroundFromStatus with initial status on start', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      vi.clearAllMocks();

      act(() => {
        result.current.startTimer();
      });

      expect(setPageBackgroundFromStatus).toHaveBeenCalledWith('blue');
    });
  });

  // ---------------------------------------------------------------------------
  // Timer ticks (fake timers)
  // ---------------------------------------------------------------------------
  describe('timer ticks', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('increments elapsedTime by ~1 after 1000ms', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      // Ticks 10 times at 0.1s each = 1 second total (floating point, use approx)
      expect(result.current.elapsedTime).toBeCloseTo(1, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // stopTimer
  // ---------------------------------------------------------------------------
  describe('stopTimer', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops the timer while preserving elapsedTime', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      const timeBeforeStop = result.current.elapsedTime;

      act(() => {
        result.current.stopTimer();
      });

      expect(result.current.isRunning).toBe(false);
      expect(result.current.elapsedTime).toBeCloseTo(timeBeforeStop, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // stopTimer -> startTimer (continue): regression for resume-from-zero bug
  // ---------------------------------------------------------------------------
  describe('stopTimer -> startTimer (continue)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('continues from the paused elapsed time on resume', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      act(() => {
        result.current.stopTimer();
      });

      expect(result.current.elapsedTime).toBeCloseTo(5, 0);

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      expect(result.current.elapsedTime).toBeCloseTo(8, 0);
    });

    it('preserves elapsed time across multiple stop/continue cycles', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      act(() => {
        result.current.stopTimer();
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      act(() => {
        result.current.stopTimer();
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(4000);
      });

      expect(result.current.elapsedTime).toBeCloseTo(12, 0);
    });

    it('starts fresh from 0 when reset is called after stop', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      act(() => {
        result.current.stopTimer();
      });

      act(() => {
        result.current.resetTimer();
      });

      expect(result.current.elapsedTime).toBe(0);

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(result.current.elapsedTime).toBeCloseTo(2, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // resetTimer
  // ---------------------------------------------------------------------------
  describe('resetTimer', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('resets isRunning, elapsedTime, and currentStatus to defaults', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      act(() => {
        result.current.resetTimer();
      });

      expect(result.current.isRunning).toBe(false);
      expect(result.current.elapsedTime).toBe(0);
      expect(result.current.currentStatus).toBe('blue');
    });
  });

  // ---------------------------------------------------------------------------
  // Status transitions
  // ---------------------------------------------------------------------------
  describe('status transitions', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('transitions blue -> green -> yellow -> red at the correct thresholds', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      // Advance to just past green threshold (30s)
      act(() => {
        vi.advanceTimersByTime(30100);
      });
      expect(result.current.currentStatus).toBe('green');

      // Advance to just past yellow threshold (45s total)
      act(() => {
        vi.advanceTimersByTime(15000);
      });
      expect(result.current.currentStatus).toBe('yellow');

      // Advance to just past red threshold (60s total)
      act(() => {
        vi.advanceTimersByTime(15000);
      });
      expect(result.current.currentStatus).toBe('red');
    });
  });

  // ---------------------------------------------------------------------------
  // updateSpeakerName
  // ---------------------------------------------------------------------------
  describe('updateSpeakerName', () => {
    it('updates only the name of the current speaker', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.updateSpeakerName('Bob');
      });

      expect(result.current.currentSpeaker.name).toBe('Bob');
      expect(result.current.currentSpeaker.role).toBe(SHORT_ROLES_SPEAKER.role);
      expect(result.current.currentSpeaker.rules).toEqual(SHORT_ROLES_SPEAKER.rules);
    });
  });

  // ---------------------------------------------------------------------------
  // Agenda CRUD
  // ---------------------------------------------------------------------------
  describe('agenda CRUD', () => {
    it('adds a speaker to the agenda with correct shape', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.addToAgenda({ name: 'Alice', role: 'Standard Speech' });
      });

      expect(result.current.agenda).toHaveLength(1);
      const item = result.current.agenda[0];
      expect(item.name).toBe('Alice');
      expect(item.role).toBe('Standard Speech');
      expect(item.rules).toBeDefined();
      expect(item.completed).toBe(false);
    });

    it('removes a speaker from the agenda by id', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      let itemId;
      act(() => {
        itemId = result.current.addToAgenda({ name: 'Alice', role: 'Standard Speech' });
      });

      act(() => {
        result.current.removeFromAgenda(itemId);
      });

      expect(result.current.agenda).toHaveLength(0);
    });

    it('marks an item as completed', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      let itemId;
      act(() => {
        itemId = result.current.addToAgenda({ name: 'Alice', role: 'Standard Speech' });
      });

      act(() => {
        result.current.markCompleted(itemId);
      });

      expect(result.current.agenda[0].completed).toBe(true);
    });

    it('clears all agenda items', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.addToAgenda({ name: 'Alice', role: 'Standard Speech' });
        result.current.addToAgenda({ name: 'Bob', role: 'Ice Breaker' });
      });

      act(() => {
        result.current.clearAllAgenda();
      });

      expect(result.current.agenda).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // importBulkSpeakers
  // ---------------------------------------------------------------------------
  describe('analytics for speakers', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('says which role was added, finished or removed, never who', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      let id;
      act(() => {
        id = result.current.addToAgenda(SHORT_ROLES_SPEAKER);
      });
      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });
      act(() => {
        result.current.startTimer();
      });
      act(() => {
        vi.advanceTimersByTime(35000);
      });
      act(() => {
        result.current.finishCurrentSpeech();
      });
      act(() => {
        result.current.removeFromAgenda(id);
      });

      expect(trackEvent).toHaveBeenCalledWith('speaker_added', { role: 'Short Roles' });
      expect(trackEvent).toHaveBeenCalledWith('speech_finished', { role: 'Short Roles', duration: 35, final_status: 'green' });
      expect(trackEvent).toHaveBeenCalledWith('speaker_removed', { role: 'Short Roles' });
    });
  });

  describe('importBulkSpeakers', () => {
    it('imports speakers from newline-separated text and returns the counts', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      let summary;
      act(() => {
        summary = result.current.importBulkSpeakers('Alice (Ice Breaker)\nBob');
      });

      // Bob names no role, so he needs one (#91)
      expect(summary).toEqual({ count: 2, needsRole: 1 });
      expect(result.current.agenda).toHaveLength(2);
      expect(result.current.agenda[1]).toMatchObject({ name: 'Bob', role: '' });
      expect(result.current.agenda[1]).not.toHaveProperty('rules');
    });

    it('imports (Table Topics Speech) with its own rules and keeps (Table Topics) as written (#91)', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.importBulkSpeakers('David Kim (Table Topics Speech)\nAlex (Table Topics)');
      });

      expect(result.current.agenda[0]).toMatchObject({
        role: 'Table Topics Speech',
        rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
      });
      expect(result.current.agenda[1]).toMatchObject({ name: 'Alex', role: 'Table Topics' });
      expect(result.current.agenda[1]).not.toHaveProperty('rules');
      expect(trackEvent).toHaveBeenCalledWith('agenda_imported', expect.objectContaining({ needs_role_count: 1 }));
    });

    it('imports "Person (A)" as custom role A with its rules', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });
      const aRules = { green: 10, yellow: 20, red: 30, graceAfterRed: 10 };

      act(() => {
        result.current.addRoleRules('A', aRules);
      });
      act(() => {
        result.current.importBulkSpeakers('Person (A)');
      });

      expect(result.current.agenda).toHaveLength(1);
      expect(result.current.agenda[0]).toMatchObject({ name: 'Person', role: 'A', rules: aRules });
    });

    it('imports a custom role whose rules were saved without a role order', () => {
      // Legacy saved rules and club presets published without `order` leave a
      // role in roleRules (and the dropdown) but out of customRoleOrder.
      const openerRules = { green: 60, yellow: 90, red: 120, graceAfterRed: 15 };
      localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Opener: openerRules }));
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      expect(result.current.roleOptions).toContain('Opener');
      act(() => {
        result.current.importBulkSpeakers('Ana (Opener)');
      });

      expect(result.current.agenda[0]).toMatchObject({ name: 'Ana', role: 'Opener', rules: openerRules });
    });

    it('reports how many imported lines got a custom role', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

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
  });

  it.each([
    ['a paste', (timer) => timer.importAgendaText('Alice (Custom)\nBob (Standard Speech)')],
    ['an AI read', (timer) => timer.importAgendaItems([{ name: 'Alice', role: 'Custom' }])],
  ])('a Custom speaker from %s follows an edit of the saved times: nobody set others by hand (#379)', (_, importRows) => {
    const edited = { green: 20, yellow: 50, red: 70, graceAfterRed: 30 };
    const { result } = renderHook(() => useAllTimer(), { wrapper });
    act(() => { importRows(result.current); });
    act(() => { result.current.updateRoleRules('Custom', edited); });
    act(() => { result.current.loadSpeakerFromAgenda(result.current.agenda[0].id); });
    expect(result.current.currentSpeaker).toMatchObject({ name: 'Alice', role: 'Custom', rules: edited });
  });

  it.each([
    ['a role at its saved rules', { name: 'Alice', role: 'Ice Breaker' }, null],
    ['Custom at the saved times', { name: 'Alice', role: 'Custom' }, null],
    ['Custom with times set by hand on the timer', { name: 'Alice', role: 'Custom' }, { green: 15, yellow: 30, red: 45, graceAfterRed: 15 }],
  ])('a new name from the Agenda tab leaves the times of a speech under way: %s (#379)', (_, speaker, byHand) => {
    const edited = { green: 90, yellow: 120, red: 150, graceAfterRed: 30 };
    const { result } = renderHook(() => useAllTimer(), { wrapper });
    let id;
    act(() => { id = result.current.addToAgenda(speaker, { activate: true }); });
    if (byHand) act(() => { result.current.setCurrentSpeaker({ ...speaker, rules: byHand }); });
    const started = result.current.currentSpeaker.rules;
    act(() => { result.current.startTimer(); });
    act(() => { result.current.updateRoleRules(speaker.role, edited); });

    // The form sends the times it shows for Custom, which are the edited ones now.
    act(() => { result.current.updateAgendaItem(id, { ...speaker, name: 'Alicia', ...(speaker.role === 'Custom' && { rules: edited }) }); });
    expect(result.current.agenda[0].name).toBe('Alicia');
    expect(result.current.currentSpeaker).toMatchObject({ name: 'Alicia', rules: started });

    // New times are meant for the speech under way too.
    const longer = { green: 200, yellow: 220, red: 240, graceAfterRed: 30 };
    act(() => { result.current.updateAgendaItem(id, { name: 'Alicia', role: 'Custom', rules: longer }); });
    expect(result.current.currentSpeaker).toMatchObject({ role: 'Custom', rules: longer });
    expect(result.current.isRunning).toBe(true);
  });

  it('a Custom row with times of its own keeps them on the clock, even if they are the saved ones when it is loaded (#379)', () => {
    const own = { id: 'c', name: 'Cy', role: 'Custom', rules: DEFAULT_ROLE_RULES.Custom, completed: false };
    localStorage.setItem('toastmaster_agenda', JSON.stringify([own, { ...own, id: 'd', name: 'Dee', savedTimes: true }]));
    const edited = { green: 90, yellow: 120, red: 150, graceAfterRed: 30 };
    const { result } = renderHook(() => useAllTimer(), { wrapper });
    for (const [id, saved, now] of [['c', edited, own.rules], ['d', own.rules, own.rules], ['d', edited, edited]]) {
      act(() => { result.current.loadSpeakerFromAgenda(id); });
      act(() => { result.current.updateRoleRules('Custom', saved); });
      expect(result.current.currentSpeaker.rules).toEqual(now);
      // Picked again, the row says the same.
      act(() => { result.current.loadSpeakerFromAgenda(id); });
      expect(result.current.currentSpeaker.rules).toEqual(now);
      act(() => { result.current.updateRoleRules('Custom', own.rules); });
    }
  });

  // ---------------------------------------------------------------------------
  // importAgendaText
  // ---------------------------------------------------------------------------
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
      const { result } = renderHook(() => useAllTimer(), { wrapper });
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
      const { result } = renderHook(() => useAllTimer(), { wrapper });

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
      const { result } = renderHook(() => useAllTimer(), { wrapper });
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
      const { result } = renderHook(() => useAllTimer(), { wrapper });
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
      const { result } = renderHook(() => useAllTimer(), { wrapper });
      let summary;

      act(() => {
        summary = result.current.importAgendaText('6:30 PM  Call to order\n6:40 PM  Speech 1: "My Journey" by John Smith');
      });

      expect(summary).toEqual({ count: 0, needsRole: 0, leftOut: 0 });
      expect(result.current.agenda).toEqual([]);
      expect(trackEvent).not.toHaveBeenCalledWith('agenda_imported', expect.anything());
    });
  });

  // ---------------------------------------------------------------------------
  // finishCurrentSpeech / reports
  // ---------------------------------------------------------------------------
  describe('finishCurrentSpeech', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('adds a report with color green when finishing in the green zone (35s)', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      // Advance to 35s (inside green zone: 30-45s)
      act(() => {
        vi.advanceTimersByTime(35000);
      });

      act(() => {
        result.current.finishCurrentSpeech();
      });

      expect(result.current.reports).toHaveLength(1);
      expect(result.current.reports[0].color).toBe('green');
      expect(result.current.reports[0].disqualified).toBe(false);
    });

    it('adds a report with "Passed red" comment when finishing past the red threshold', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      // Advance to 65s (past red at 60s, but within grace of 15s so not disqualified)
      act(() => {
        vi.advanceTimersByTime(65000);
      });

      act(() => {
        result.current.finishCurrentSpeech();
      });

      expect(result.current.reports).toHaveLength(1);
      expect(result.current.reports[0].comments).toMatch(/Passed red/i);
      expect(result.current.reports[0].disqualified).toBe(false);
    });

    it('adds a report with "before green" comment when finishing before green threshold', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      // Advance to 20s (before green at 30s)
      act(() => {
        vi.advanceTimersByTime(20000);
      });

      act(() => {
        result.current.finishCurrentSpeech();
      });

      expect(result.current.reports).toHaveLength(1);
      expect(result.current.reports[0].comments).toMatch(/before green/i);
    });

    it('marks report as disqualified when finishing past red + grace (76s)', () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.setCurrentSpeaker(SHORT_ROLES_SPEAKER);
      });

      act(() => {
        result.current.startTimer();
      });

      // Advance to 76s (past red:60 + grace:15 = 75s)
      act(() => {
        vi.advanceTimersByTime(76000);
      });

      act(() => {
        result.current.finishCurrentSpeech();
      });

      expect(result.current.reports).toHaveLength(1);
      expect(result.current.reports[0].disqualified).toBe(true);
      expect(result.current.reports[0].comments).toMatch(/\(Disqualified\)/);
    });
  });

  // ---------------------------------------------------------------------------
  // Role rules
  // ---------------------------------------------------------------------------
  describe('role rules', () => {
    it('adds a custom role rule', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.addRoleRules('My Custom', { green: 10, yellow: 20, red: 30, graceAfterRed: 10 });
      });

      expect(result.current.roleRules['My Custom']).toEqual({
        green: 10,
        yellow: 20,
        red: 30,
        graceAfterRed: 10,
      });
    });

    it('updates an existing role rule', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.addRoleRules('My Custom', { green: 10, yellow: 20, red: 30, graceAfterRed: 10 });
      });

      act(() => {
        result.current.updateRoleRules('My Custom', { green: 15, yellow: 25, red: 35, graceAfterRed: 10 });
      });

      expect(result.current.roleRules['My Custom']).toEqual({
        green: 15,
        yellow: 25,
        red: 35,
        graceAfterRed: 10,
      });
    });

    it('removes a builtin role by hiding it (disappears from roleOptions)', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      // Verify Short Roles is visible initially
      expect(result.current.roleOptions).toContain('Short Roles');

      act(() => {
        result.current.removeRoleRules('Short Roles');
      });

      expect(result.current.roleOptions).not.toContain('Short Roles');
    });

    it('removes a custom role entirely from roleRules', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      act(() => {
        result.current.addRoleRules('My Custom', { green: 10, yellow: 20, red: 30, graceAfterRed: 10 });
      });

      act(() => {
        result.current.removeRoleRules('My Custom');
      });

      expect(result.current.roleRules['My Custom']).toBeUndefined();
    });

    it('restores all builtin roles after resetAllRoleRulesToDefaults', () => {
      const { result } = renderHook(() => useAllTimer(), { wrapper });

      // Hide a builtin role first
      act(() => {
        result.current.removeRoleRules('Short Roles');
      });

      expect(result.current.roleOptions).not.toContain('Short Roles');

      act(() => {
        result.current.resetAllRoleRulesToDefaults();
      });

      expect(result.current.roleOptions).toContain('Short Roles');
    });
  });
});

// #168 (AC-12): the web Live tab follows the Zoom app, so its context grows the
// same agenda calls: addToAgenda(speaker, { activate, insertAfter }) and
// renameAgendaSpeaker(id, name). Without insertAfter, an add still appends (the
// Agenda tab's form and the imports build the running order that way).
describe('agenda calls for on-the-spot speakers (#168)', () => {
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

  it('AC-1: addToAgenda inserts right after the given row; without it, appends', () => {
    const { result } = renderHook(() => useAllTimer(), { wrapper });

    act(() => {
      result.current.addToAgenda({ name: 'Dana', role: 'Table Topics Speech' }, { insertAfter: 'b' });
    });
    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole']);
    expect(result.current.agenda[2]).toMatchObject({ name: 'Dana', role: 'Table Topics Speech', rules: TABLE_TOPICS });

    act(() => {
      result.current.addToAgenda({ name: 'Eve', role: 'Standard Speech' });
    });
    expect(names(result.current.agenda)).toEqual(['Ana', 'Jordan', 'Dana', 'Cole', 'Eve']);
  });

  it('AC-1: with activate, the new speaker is loaded under their own rules', () => {
    const { result } = renderHook(() => useAllTimer(), { wrapper });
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

  it('AC-13: without activate, the loaded speaker stays', () => {
    const { result } = renderHook(() => useAllTimer(), { wrapper });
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

  it('renameAgendaSpeaker renames in place, and the loaded speaker follows', () => {
    const { result } = renderHook(() => useAllTimer(), { wrapper });
    expect(typeof result.current.renameAgendaSpeaker, 'the web context offers renameAgendaSpeaker()').toBe('function');
    act(() => {
      result.current.loadSpeakerFromAgenda('b');
    });

    act(() => {
      result.current.renameAgendaSpeaker('b', 'Dana');
    });

    expect(names(result.current.agenda)).toEqual(['Ana', 'Dana', 'Cole']);
    expect(result.current.agenda[1]).toMatchObject({ id: 'b', role: 'Ice Breaker' });
    expect(result.current.currentSpeaker).toMatchObject({ name: 'Dana', role: 'Ice Breaker' });
  });
});

describe('addRoleRules: a built-in role the user had removed (#241)', () => {
  beforeEach(() => localStorage.clear());

  it('comes back for good, in its own place', () => {
    const rules = { green: 200, yellow: 260, red: 320, graceAfterRed: 30 };
    const first = renderHook(() => useAllTimer(), { wrapper });
    const order = first.result.current.roleOptions;
    act(() => first.result.current.removeRoleRules('Ice Breaker'));
    expect(first.result.current.roleOptions).not.toContain('Ice Breaker');
    act(() => first.result.current.addRoleRules('Ice Breaker', rules));
    expect(first.result.current.roleOptions).toEqual(order);
    first.unmount();

    // The next open reads the saved list.
    const second = renderHook(() => useAllTimer(), { wrapper });
    expect(second.result.current.roleOptions).toEqual(order);
    expect(second.result.current.roleRules['Ice Breaker']).toEqual(rules);
  });
});
