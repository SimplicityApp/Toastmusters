import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CLUB_PROMPT,
  EMAIL_PROMPT,
  REVIEW_PROMPT,
  PRO_LAUNCH_PROMPT,
  NEW_LOOK_PROMPT,
  NEW_LOOK_REVERT_PROMPT,
  NEW_LOOK_FEEDBACK_DAYS,
  NEW_LOOK_FEEDBACK_SPEECHES,
  NEW_LOOK_REVERTS_BEFORE_ASK,
  recordNewLookRevert,
  DEFAULT_PROMPTS,
  PRO_LAUNCH_BADGE_DAYS,
  GLOBAL_COOLDOWN_DAYS,
  PROMPT_ORDER,
  PROMPT_RULES,
  isProLaunchBadgeDue,
  forcePrompt,
  isPromptDebugMode,
  isPromptDue,
  loadPromptState,
  markPromptAnswered,
  markPromptDeclined,
  markPromptShown,
  recordSpeechFinished,
  resetPromptState,
  savePromptState,
  selectDuePrompt,
  subscribeToForcedPrompt,
  subscribeToPromptState,
} from '../promptScheduler.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 6, 30);

// Production cadence, pinned so these assertions hold whatever
// VITE_ENABLE_DEBUG_PANEL happens to be set to in the shell running the tests.
const STRICT = { ignoreTimeGates: false };

function finishSpeeches(count) {
  for (let i = 0; i < count; i += 1) recordSpeechFinished();
}

beforeEach(() => {
  localStorage.clear();
});

describe('recordSpeechFinished', () => {
  it('accumulates finished speeches across reloads', () => {
    finishSpeeches(3);
    expect(loadPromptState().speechesFinished).toBe(3);

    // A fresh load reads the same localStorage payload.
    expect(loadPromptState().speechesFinished).toBe(3);
  });

  it('notifies subscribers with the new state', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToPromptState(listener);

    recordSpeechFinished();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].speechesFinished).toBe(1);

    unsubscribe();
    recordSpeechFinished();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('first ask', () => {
  it('stays quiet below the club threshold', () => {
    finishSpeeches(PROMPT_RULES[CLUB_PROMPT].firstAskAfterSpeeches - 1);
    expect(selectDuePrompt(loadPromptState(), NOW)).toBeNull();
  });

  it('asks the club question once its threshold is reached', () => {
    finishSpeeches(PROMPT_RULES[CLUB_PROMPT].firstAskAfterSpeeches);
    expect(selectDuePrompt(loadPromptState(), NOW)).toBe(CLUB_PROMPT);
  });

  it('prefers the club question when both prompts are due', () => {
    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    const state = loadPromptState();

    expect(isPromptDue(CLUB_PROMPT, state, NOW)).toBe(true);
    expect(isPromptDue(REVIEW_PROMPT, state, NOW)).toBe(true);
    expect(selectDuePrompt(state, NOW)).toBe(CLUB_PROMPT);
  });

  it('skips prompts this app does not support', () => {
    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    expect(selectDuePrompt(loadPromptState(), NOW, [REVIEW_PROMPT])).toBe(REVIEW_PROMPT);
  });
});

describe('global cooldown', () => {
  it('holds the second prompt back until the cooldown expires', () => {
    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    markPromptShown(CLUB_PROMPT, NOW);
    markPromptAnswered(CLUB_PROMPT);

    // Review is otherwise due, but the club ask just happened.
    expect(selectDuePrompt(loadPromptState(), NOW + DAY_MS, DEFAULT_PROMPTS, STRICT)).toBeNull();
    expect(
      selectDuePrompt(loadPromptState(), NOW + GLOBAL_COOLDOWN_DAYS * DAY_MS, DEFAULT_PROMPTS, STRICT)
    ).toBe(REVIEW_PROMPT);
  });
});

describe('re-asking a dismissed prompt', () => {
  const rules = PROMPT_RULES[CLUB_PROMPT];

  beforeEach(() => {
    finishSpeeches(rules.firstAskAfterSpeeches);
    markPromptShown(CLUB_PROMPT, NOW);
  });

  it('requires both more speeches and more elapsed days', () => {
    const laterEnough = NOW + rules.daysBetweenAsks * DAY_MS;

    // Enough time, not enough usage.
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), laterEnough, STRICT)).toBe(false);

    finishSpeeches(rules.speechesBetweenAsks);

    // Enough usage, not enough time.
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW + DAY_MS, STRICT)).toBe(false);

    // Both satisfied.
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), laterEnough, STRICT)).toBe(true);
  });

  it('gives up after maxAsks', () => {
    let when = NOW;
    for (let ask = 1; ask < rules.maxAsks; ask += 1) {
      finishSpeeches(rules.speechesBetweenAsks);
      when += rules.daysBetweenAsks * DAY_MS;
      expect(isPromptDue(CLUB_PROMPT, loadPromptState(), when, STRICT)).toBe(true);
      markPromptShown(CLUB_PROMPT, when);
    }

    finishSpeeches(rules.speechesBetweenAsks * 10);
    when += rules.daysBetweenAsks * DAY_MS * 10;
    expect(loadPromptState().prompts[CLUB_PROMPT].asks).toBe(rules.maxAsks);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), when, STRICT)).toBe(false);
  });
});

describe('terminal resolutions', () => {
  const far = NOW + 365 * DAY_MS;

  it.each([
    ['answered', markPromptAnswered],
    ['declined', markPromptDeclined],
  ])('never asks again once %s', (_label, resolveFn) => {
    finishSpeeches(PROMPT_RULES[CLUB_PROMPT].firstAskAfterSpeeches);
    markPromptShown(CLUB_PROMPT, NOW);
    resolveFn(CLUB_PROMPT);

    finishSpeeches(100);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), far, STRICT)).toBe(false);
  });
});

describe('dev mode (VITE_ENABLE_DEBUG_PANEL=true)', () => {
  it('reads the flag from the environment', () => {
    vi.stubEnv('VITE_ENABLE_DEBUG_PANEL', 'true');
    expect(isPromptDebugMode()).toBe(true);

    // Only the exact string 'true' counts — the panel's own default is "not false".
    vi.stubEnv('VITE_ENABLE_DEBUG_PANEL', 'false');
    expect(isPromptDebugMode()).toBe(false);

    vi.unstubAllEnvs();
  });

  it('re-asks a dismissed prompt without waiting out the days', () => {
    const rules = PROMPT_RULES[CLUB_PROMPT];
    finishSpeeches(rules.firstAskAfterSpeeches);
    markPromptShown(CLUB_PROMPT, NOW);
    finishSpeeches(rules.speechesBetweenAsks);

    const soon = NOW + 60 * 1000;
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), soon, STRICT)).toBe(false);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), soon, { ignoreTimeGates: true })).toBe(true);
  });

  it('lets the second prompt through the global cooldown', () => {
    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    markPromptShown(CLUB_PROMPT, NOW);
    markPromptAnswered(CLUB_PROMPT);

    const soon = NOW + 60 * 1000;
    expect(selectDuePrompt(loadPromptState(), soon, DEFAULT_PROMPTS, STRICT)).toBeNull();
    expect(selectDuePrompt(loadPromptState(), soon, DEFAULT_PROMPTS, { ignoreTimeGates: true })).toBe(
      REVIEW_PROMPT
    );
  });

  it('still respects answered, declined, maxAsks and the usage thresholds', () => {
    const loose = { ignoreTimeGates: true };
    const rules = PROMPT_RULES[CLUB_PROMPT];

    // Usage threshold is not a time gate.
    finishSpeeches(rules.firstAskAfterSpeeches - 1);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW, loose)).toBe(false);

    finishSpeeches(1);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW, loose)).toBe(true);

    // The ask cap still ends it.
    for (let ask = 0; ask < rules.maxAsks; ask += 1) {
      markPromptShown(CLUB_PROMPT, NOW);
      finishSpeeches(rules.speechesBetweenAsks);
    }
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW, loose)).toBe(false);

    // And declining is still permanent.
    localStorage.clear();
    finishSpeeches(rules.firstAskAfterSpeeches);
    markPromptDeclined(CLUB_PROMPT);
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW, loose)).toBe(false);
  });
});

describe('stored state', () => {
  it('survives a partial or corrupt payload', () => {
    localStorage.setItem('toastmaster_prompts', 'not json');
    expect(loadPromptState().speechesFinished).toBe(0);

    savePromptState({ speechesFinished: 12 });
    const state = loadPromptState();
    expect(state.speechesFinished).toBe(12);
    expect(state.prompts[CLUB_PROMPT]).toEqual({
      asks: 0,
      lastAskAt: 0,
      lastAskAtSpeeches: 0,
      resolution: null,
    });
    expect(isPromptDue(CLUB_PROMPT, state, NOW)).toBe(true);
  });

  it('ignores an unknown resolution value', () => {
    savePromptState({
      speechesFinished: 50,
      prompts: { [CLUB_PROMPT]: { resolution: 'maybe-later' } },
    });
    expect(isPromptDue(CLUB_PROMPT, loadPromptState(), NOW)).toBe(true);
  });

  it('resetPromptState clears history and notifies', () => {
    finishSpeeches(5);
    const listener = vi.fn();
    const unsubscribe = subscribeToPromptState(listener);

    resetPromptState();

    expect(loadPromptState().speechesFinished).toBe(0);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ speechesFinished: 0 }));
    unsubscribe();
  });

  it.each([
    ['markPromptShown', () => markPromptShown(CLUB_PROMPT, NOW)],
    ['markPromptAnswered', () => markPromptAnswered(CLUB_PROMPT)],
  ])('%s notifies subscribers, so a debug readout stays live', (_label, mutate) => {
    const listener = vi.fn();
    const unsubscribe = subscribeToPromptState(listener);

    mutate();

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ prompts: expect.any(Object) })
    );
    unsubscribe();
  });
});

describe('forcePrompt (debug panel)', () => {
  it('hands the prompt key to subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToForcedPrompt(listener);

    forcePrompt(REVIEW_PROMPT);

    expect(listener).toHaveBeenCalledWith(REVIEW_PROMPT);
    unsubscribe();
  });

  // Forcing a prompt is a preview, not an ask — otherwise testing the copy would
  // burn one of the three asks the cadence allows.
  it('records nothing, so the cadence is untouched', () => {
    finishSpeeches(3);
    forcePrompt(CLUB_PROMPT);

    const state = loadPromptState();
    expect(state.prompts[CLUB_PROMPT].asks).toBe(0);
    expect(state.lastPromptAt).toBe(0);
    expect(isPromptDue(CLUB_PROMPT, state, NOW, STRICT)).toBe(true);
  });

  it('stops calling a listener once unsubscribed', () => {
    const listener = vi.fn();
    subscribeToForcedPrompt(listener)();

    forcePrompt(CLUB_PROMPT);

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('the Pro launch announcement', () => {
  const ALL = PROMPT_ORDER;

  it('is never picked unless the app enables it', () => {
    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    const state = loadPromptState();

    expect(isPromptDue(PRO_LAUNCH_PROMPT, state, NOW)).toBe(true);
    expect(DEFAULT_PROMPTS).not.toContain(PRO_LAUNCH_PROMPT);
    expect(selectDuePrompt(state, NOW)).toBe(CLUB_PROMPT);
  });

  it('is due after the first finished speech, and goes ahead of the others', () => {
    expect(selectDuePrompt(loadPromptState(), NOW, ALL)).toBeNull();
    finishSpeeches(1);
    expect(selectDuePrompt(loadPromptState(), NOW, ALL)).toBe(PRO_LAUNCH_PROMPT);

    finishSpeeches(PROMPT_RULES[REVIEW_PROMPT].firstAskAfterSpeeches);
    expect(selectDuePrompt(loadPromptState(), NOW, ALL)).toBe(PRO_LAUNCH_PROMPT);
  });

  it('is shown once: a dismissal retires it, however much the timer is used after', () => {
    finishSpeeches(1);
    markPromptShown(PRO_LAUNCH_PROMPT, NOW);

    finishSpeeches(100);
    const muchLater = NOW + 365 * DAY_MS;
    expect(isPromptDue(PRO_LAUNCH_PROMPT, loadPromptState(), muchLater, STRICT)).toBe(false);
    expect(isPromptDue(PRO_LAUNCH_PROMPT, loadPromptState(), muchLater, { ignoreTimeGates: true })).toBe(false);
  });

  it('holds the club question back for the global cooldown after it shows', () => {
    finishSpeeches(PROMPT_RULES[CLUB_PROMPT].firstAskAfterSpeeches);
    markPromptShown(PRO_LAUNCH_PROMPT, NOW);

    expect(selectDuePrompt(loadPromptState(), NOW + DAY_MS, ALL, STRICT)).toBeNull();
    expect(
      selectDuePrompt(loadPromptState(), NOW + GLOBAL_COOLDOWN_DAYS * DAY_MS, ALL, STRICT)
    ).toBe(CLUB_PROMPT);
  });

  it('is not due once answered (any Upgrade dialog marks it)', () => {
    finishSpeeches(1);
    markPromptAnswered(PRO_LAUNCH_PROMPT);
    expect(selectDuePrompt(loadPromptState(), NOW, ALL)).toBeNull();
  });

  it('keeps an old browser\'s stored prompts and adds the new record', () => {
    savePromptState({
      speechesFinished: 40,
      lastPromptAt: NOW - 30 * DAY_MS,
      prompts: { [CLUB_PROMPT]: { asks: 1, resolution: 'answered' } },
    });
    const state = loadPromptState();
    expect(state.prompts[CLUB_PROMPT].resolution).toBe('answered');
    expect(state.prompts[PRO_LAUNCH_PROMPT]).toEqual({
      asks: 0,
      lastAskAt: 0,
      lastAskAtSpeeches: 0,
      resolution: null,
    });
    expect(selectDuePrompt(state, NOW, ALL, STRICT)).toBe(PRO_LAUNCH_PROMPT);
  });
});

describe('isProLaunchBadgeDue', () => {
  it('shows before the announcement has had its chance', () => {
    expect(isProLaunchBadgeDue(loadPromptState(), NOW)).toBe(true);
  });

  it('stays for the badge window after the announcement was dismissed, then goes', () => {
    markPromptShown(PRO_LAUNCH_PROMPT, NOW);
    const state = loadPromptState();
    expect(isProLaunchBadgeDue(state, NOW + (PRO_LAUNCH_BADGE_DAYS - 1) * DAY_MS)).toBe(true);
    expect(isProLaunchBadgeDue(state, NOW + PRO_LAUNCH_BADGE_DAYS * DAY_MS)).toBe(false);
  });

  it('goes as soon as the user has looked at Pro', () => {
    markPromptAnswered(PRO_LAUNCH_PROMPT);
    expect(isProLaunchBadgeDue(loadPromptState(), NOW)).toBe(false);
  });

  it('is false for a missing or malformed state', () => {
    expect(isProLaunchBadgeDue(null, NOW)).toBe(false);
    expect(isProLaunchBadgeDue({ prompts: {} }, NOW)).toBe(false);
  });
});

describe('the new look\'s questions', () => {
  // Local noon on three different days, so a time zone cannot fold two into one.
  const DAY1 = new Date(2026, 11, 1, 12).getTime();
  const DAY2 = new Date(2026, 11, 8, 12).getTime();
  const LATER_DAY2 = new Date(2026, 11, 8, 20).getTime();
  const onNewLook = (now, count = 1) => {
    for (let i = 0; i < count; i += 1) recordSpeechFinished({ newLook: true, now });
  };
  const due = (key, now = DAY2, options = STRICT) => isPromptDue(key, loadPromptState(), now, options);

  it('asks "how do you like it" once the new look was used on two days with three speeches', () => {
    expect(NEW_LOOK_FEEDBACK_DAYS).toBe(2);
    expect(NEW_LOOK_FEEDBACK_SPEECHES).toBe(3);
    onNewLook(DAY1, 2);
    expect(due(NEW_LOOK_PROMPT, DAY1)).toBe(false);
    // A third speech on the same day: still one day.
    onNewLook(DAY1);
    expect(loadPromptState().newLook).toMatchObject({ days: ['2026-12-01'], speeches: 3 });
    expect(due(NEW_LOOK_PROMPT, DAY1)).toBe(false);
    onNewLook(DAY2);
    expect(loadPromptState().newLook).toMatchObject({ days: ['2026-12-01', '2026-12-08'], speeches: 4 });
    expect(due(NEW_LOOK_PROMPT)).toBe(true);
  });

  it('needs three speeches even across two days', () => {
    onNewLook(DAY1);
    onNewLook(DAY2);
    expect(due(NEW_LOOK_PROMPT)).toBe(false);
    onNewLook(LATER_DAY2);
    expect(due(NEW_LOOK_PROMPT, LATER_DAY2)).toBe(true);
  });

  it('counts only speeches finished on the new look', () => {
    recordSpeechFinished({ now: DAY1 });
    recordSpeechFinished({ now: DAY2 });
    finishSpeeches(5);
    expect(loadPromptState().newLook).toMatchObject({ days: [], speeches: 0 });
    expect(due(NEW_LOOK_PROMPT)).toBe(false);
    expect(loadPromptState().speechesFinished).toBe(7);
  });

  it('asks once only, whatever the answer, and waits out another prompt shown recently', () => {
    onNewLook(DAY1, 2);
    onNewLook(DAY2);
    markPromptShown(CLUB_PROMPT, DAY2 - DAY_MS);
    expect(due(NEW_LOOK_PROMPT)).toBe(false);
    const later = DAY2 + GLOBAL_COOLDOWN_DAYS * DAY_MS;
    expect(due(NEW_LOOK_PROMPT, later)).toBe(true);
    markPromptShown(NEW_LOOK_PROMPT, later);
    // Dismissed (no answer): never again.
    onNewLook(later + 30 * DAY_MS, 10);
    expect(due(NEW_LOOK_PROMPT, later + 60 * DAY_MS)).toBe(false);
  });

  it('is picked before the club and review prompts when the app enables it', () => {
    finishSpeeches(20);
    onNewLook(DAY1, 2);
    onNewLook(DAY2);
    const state = loadPromptState();
    expect(selectDuePrompt(state, DAY2, [CLUB_PROMPT, REVIEW_PROMPT, NEW_LOOK_PROMPT], STRICT)).toBe(NEW_LOOK_PROMPT);
    // Not enabled (today's panel): the club question as before.
    expect(selectDuePrompt(state, DAY2, DEFAULT_PROMPTS, STRICT)).toBe(CLUB_PROMPT);
  });

  it('asks "what made you switch back" from the second switch back, once, cooldown or not', () => {
    expect(NEW_LOOK_REVERTS_BEFORE_ASK).toBe(2);
    expect(recordNewLookRevert()).toBe(1);
    expect(due(NEW_LOOK_REVERT_PROMPT)).toBe(false);
    markPromptShown(CLUB_PROMPT, DAY2 - 1000);
    expect(recordNewLookRevert()).toBe(2);
    expect(due(NEW_LOOK_REVERT_PROMPT)).toBe(true);
    expect(selectDuePrompt(loadPromptState(), DAY2, [NEW_LOOK_REVERT_PROMPT, CLUB_PROMPT], STRICT)).toBe(
      NEW_LOOK_REVERT_PROMPT
    );
    markPromptShown(NEW_LOOK_REVERT_PROMPT, DAY2);
    recordNewLookRevert();
    expect(due(NEW_LOOK_REVERT_PROMPT, DAY2 + 90 * DAY_MS)).toBe(false);
    // It starts the cooldown for the others like any prompt.
    expect(loadPromptState().lastPromptAt).toBe(DAY2);
  });

  it('notifies a switch back, so a panel can pick the question up', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToPromptState(listener);
    recordNewLookRevert();
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ newLook: expect.objectContaining({ reverts: 1 }) }));
    unsubscribe();
  });

  it('reads an older payload without the new look, and drops bad days', () => {
    localStorage.setItem('toastmaster_prompts', JSON.stringify({ speechesFinished: 4, prompts: {} }));
    expect(loadPromptState().newLook).toEqual({ days: [], speeches: 0, reverts: 0 });
    expect(loadPromptState().prompts[NEW_LOOK_PROMPT]).toMatchObject({ asks: 0, resolution: null });
    localStorage.setItem(
      'toastmaster_new_look_prompts',
      JSON.stringify({ newLook: { days: ['2026-12-01', 'nope', 5, '2026-12-01', '2026-12-02'], speeches: 'x', reverts: 1 } })
    );
    expect(loadPromptState().newLook).toEqual({ days: ['2026-12-01', '2026-12-02'], speeches: 0, reverts: 1 });
    localStorage.setItem('toastmaster_new_look_prompts', 'not json');
    expect(loadPromptState().speechesFinished).toBe(4);
  });

  it('keeps the new look\'s part on this device, out of the synced prompt state', () => {
    onNewLook(DAY1, 2);
    expect(recordNewLookRevert()).toBe(1);
    markPromptShown(NEW_LOOK_PROMPT, DAY2);
    const synced = JSON.parse(localStorage.getItem('toastmaster_prompts'));
    expect(synced.newLook).toBeUndefined();
    expect(synced.prompts[NEW_LOOK_PROMPT]).toBeUndefined();
    expect(synced.prompts[NEW_LOOK_REVERT_PROMPT]).toBeUndefined();
    // The shared part still counts every speech and starts the cooldown.
    expect(synced).toMatchObject({ speechesFinished: 2, lastPromptAt: DAY2 });
    const device = JSON.parse(localStorage.getItem('toastmaster_new_look_prompts'));
    expect(device.newLook).toMatchObject({ days: ['2026-12-01'], speeches: 2, reverts: 1 });
    expect(device.prompts[NEW_LOOK_PROMPT]).toMatchObject({ asks: 1, lastAskAt: DAY2 });
  });

  it('ignores another device\'s new-look counts in the synced state, and survives an older build\'s write', () => {
    recordNewLookRevert();
    markPromptShown(NEW_LOOK_PROMPT, DAY2);
    // Another device (or an older build) writes the whole synced key.
    localStorage.setItem(
      'toastmaster_prompts',
      JSON.stringify({
        speechesFinished: 40,
        newLook: { days: ['2026-11-01', '2026-11-02'], speeches: 9, reverts: 5 },
        prompts: { [NEW_LOOK_PROMPT]: { asks: 0 }, [NEW_LOOK_REVERT_PROMPT]: { asks: 0 } },
      })
    );
    const state = loadPromptState();
    expect(state.speechesFinished).toBe(40);
    expect(state.newLook).toEqual({ days: [], speeches: 0, reverts: 1 });
    expect(state.prompts[NEW_LOOK_PROMPT].asks).toBe(1);
    expect(due(NEW_LOOK_REVERT_PROMPT)).toBe(false);
  });

  it('forgets this device\'s part too when the history is reset', () => {
    recordNewLookRevert();
    resetPromptState();
    expect(localStorage.getItem('toastmaster_new_look_prompts')).toBeNull();
    expect(loadPromptState().newLook.reverts).toBe(0);
  });

  it('keeps only the last week of days', () => {
    for (let day = 1; day <= 10; day += 1) onNewLook(new Date(2026, 11, day, 12).getTime());
    const { days } = loadPromptState().newLook;
    expect(days).toHaveLength(7);
    expect(days[0]).toBe('2026-12-04');
    expect(days.at(-1)).toBe('2026-12-10');
  });

  it('lists both questions in the order the debug panel and the picker use', () => {
    expect(PROMPT_ORDER).toEqual([NEW_LOOK_REVERT_PROMPT, PRO_LAUNCH_PROMPT, NEW_LOOK_PROMPT, CLUB_PROMPT, EMAIL_PROMPT, REVIEW_PROMPT]);
    expect(PROMPT_RULES[NEW_LOOK_PROMPT].maxAsks).toBe(1);
    expect(PROMPT_RULES[NEW_LOOK_REVERT_PROMPT].maxAsks).toBe(1);
  });
});

describe('the email question', () => {
  const due = (now, enabled = [CLUB_PROMPT, EMAIL_PROMPT, REVIEW_PROMPT]) => selectDuePrompt(loadPromptState(), now, enabled, STRICT);

  it('is asked only by an app that names it', () => {
    finishSpeeches(20);
    markPromptAnswered(CLUB_PROMPT);
    expect(DEFAULT_PROMPTS).not.toContain(EMAIL_PROMPT);
    expect(selectDuePrompt(loadPromptState(), NOW, undefined, STRICT)).toBe(REVIEW_PROMPT);
    expect(due(NOW)).toBe(EMAIL_PROMPT);
  });

  it('waits for the club question, then for the cooldown after it', () => {
    finishSpeeches(3);
    expect(due(NOW)).toBe(CLUB_PROMPT);
    markPromptShown(CLUB_PROMPT, NOW);
    expect(due(NOW + DAY_MS)).toBeNull();
    expect(due(NOW + GLOBAL_COOLDOWN_DAYS * DAY_MS)).toBe(EMAIL_PROMPT);
  });

  it('closed without an answer, it comes back once, a month and five speeches later, then never', () => {
    finishSpeeches(3);
    markPromptShown(EMAIL_PROMPT, NOW);
    finishSpeeches(5);
    expect(due(NOW + 29 * DAY_MS, [EMAIL_PROMPT])).toBeNull();
    expect(due(NOW + 30 * DAY_MS, [EMAIL_PROMPT])).toBe(EMAIL_PROMPT);
    markPromptShown(EMAIL_PROMPT, NOW + 30 * DAY_MS);
    finishSpeeches(100);
    expect(due(NOW + 400 * DAY_MS, [EMAIL_PROMPT])).toBeNull();
  });
});
