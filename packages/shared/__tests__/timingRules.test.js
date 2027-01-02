import {
  DEFAULT_ROLE_RULES,
  ROLE_OPTIONS,
  DEFAULT_CUSTOM_RULES,
  getDefaultGraceAfterRed,
  deriveBreakRules,
  timingFor,
  withRoleRules,
  keepsTiming,
  timesInOrder,
  BREAK_ROLE,
} from '../timingRules.js';

describe('timesInOrder', () => {
  it.each([
    [30, 45, 60, true],
    [0, 45, 60, false],
    [45, 45, 60, false],
    [90, 45, 60, false],
    [30, 60, 60, false],
    [30, 75, 60, false],
  ])('%i, %i, %i: %s', (green, yellow, red, inOrder) => {
    expect(timesInOrder({ green, yellow, red })).toBe(inOrder);
  });
});

describe('DEFAULT_ROLE_RULES', () => {
  it('contains exactly 8 roles', () => {
    expect(Object.keys(DEFAULT_ROLE_RULES)).toHaveLength(8);
  });

  it('contains all expected role names', () => {
    const expectedRoles = [
      'Short Roles',
      'Table Topics Speech',
      'Table Topics Evaluation',
      'Standard Speech',
      'Ice Breaker',
      'Speech Evaluation',
      'General Evaluation',
      'Custom',
    ];
    expectedRoles.forEach(role => {
      expect(DEFAULT_ROLE_RULES).toHaveProperty(role);
    });
  });

  it('has green < yellow < red for every role', () => {
    Object.entries(DEFAULT_ROLE_RULES).forEach(([role, rules]) => {
      expect(rules.green).toBeLessThan(rules.yellow);
      expect(rules.yellow).toBeLessThan(rules.red);
    });
  });

  it('has a numeric graceAfterRed for every role', () => {
    Object.entries(DEFAULT_ROLE_RULES).forEach(([role, rules]) => {
      expect(typeof rules.graceAfterRed).toBe('number');
    });
  });

  it('has correct values for Standard Speech', () => {
    expect(DEFAULT_ROLE_RULES['Standard Speech']).toEqual({
      green: 300,
      yellow: 360,
      red: 420,
      graceAfterRed: 30,
    });
  });

  it('has correct values for Short Roles', () => {
    expect(DEFAULT_ROLE_RULES['Short Roles']).toEqual({
      green: 30,
      yellow: 45,
      red: 60,
      graceAfterRed: 15,
    });
  });

  it('has correct values for Table Topics Evaluation', () => {
    expect(DEFAULT_ROLE_RULES['Table Topics Evaluation']).toEqual({
      green: 30,
      yellow: 45,
      red: 60,
      graceAfterRed: 15,
    });
  });
});

describe('ROLE_OPTIONS', () => {
  it('has exactly 8 entries', () => {
    expect(ROLE_OPTIONS).toHaveLength(8);
  });

  it('matches the keys of DEFAULT_ROLE_RULES', () => {
    expect(ROLE_OPTIONS).toEqual(Object.keys(DEFAULT_ROLE_RULES));
  });
});

describe('DEFAULT_CUSTOM_RULES', () => {
  it('is a shallow clone of the Custom role rules', () => {
    expect(DEFAULT_CUSTOM_RULES).toEqual(DEFAULT_ROLE_RULES['Custom']);
  });

  it('is not the same object reference as DEFAULT_ROLE_RULES["Custom"]', () => {
    expect(DEFAULT_CUSTOM_RULES).not.toBe(DEFAULT_ROLE_RULES['Custom']);
  });
});

describe('getDefaultGraceAfterRed', () => {
  it('returns 15 for Short Roles', () => {
    expect(getDefaultGraceAfterRed('Short Roles')).toBe(15);
  });

  it('returns 15 for Table Topics Evaluation', () => {
    expect(getDefaultGraceAfterRed('Table Topics Evaluation')).toBe(15);
  });

  it('returns 30 for Standard Speech', () => {
    expect(getDefaultGraceAfterRed('Standard Speech')).toBe(30);
  });

  it('returns 30 for Ice Breaker', () => {
    expect(getDefaultGraceAfterRed('Ice Breaker')).toBe(30);
  });

  it('returns 30 for Speech Evaluation', () => {
    expect(getDefaultGraceAfterRed('Speech Evaluation')).toBe(30);
  });

  it('returns 30 for General Evaluation', () => {
    expect(getDefaultGraceAfterRed('General Evaluation')).toBe(30);
  });

  it('returns 30 for Table Topics Speech', () => {
    expect(getDefaultGraceAfterRed('Table Topics Speech')).toBe(30);
  });
});

describe('deriveBreakRules', () => {
  it('splits the total 60/80/100, so every break has the same rhythm', () => {
    expect(deriveBreakRules(600)).toMatchObject({ green: 360, yellow: 480, red: 600 });
    expect(deriveBreakRules(300)).toMatchObject({ green: 180, yellow: 240, red: 300 });
    expect(deriveBreakRules(180)).toMatchObject({ green: 108, yellow: 144, red: 180 });
  });

  it('marks the rules as a countdown with no disqualification grace', () => {
    expect(deriveBreakRules(600)).toMatchObject({ countdown: true, graceAfterRed: 0 });
  });

  it('clamps absurd lengths to something a timer can run', () => {
    // A half-typed custom value must not produce a zero-length break.
    expect(deriveBreakRules(0).red).toBe(30);
    expect(deriveBreakRules(undefined).red).toBe(30);
  });
});

describe('timingFor and withRoleRules (#379)', () => {
  const saved = { ...DEFAULT_ROLE_RULES, Custom: { green: 90, yellow: 120, red: 150, graceAfterRed: 15 } };
  const edited = { ...saved, Custom: { green: 10, yellow: 20, red: 30, graceAfterRed: 15 }, 'Ice Breaker': { green: 1, yellow: 2, red: 3 } };
  const byHand = { green: 15, yellow: 30, red: 45, graceAfterRed: 15 };
  const speaker = (role, rules) => ({ role, ...timingFor({ role, rules }, saved) });

  it('gives a speaker the rules they came with, or the saved ones of their role', () => {
    expect(speaker('Ice Breaker').rules).toBe(DEFAULT_ROLE_RULES['Ice Breaker']);
    expect(speaker('Custom').rules).toBe(saved.Custom);
    expect(speaker('Custom', byHand).rules).toBe(byHand);
    expect(speaker('A role since removed').rules).toBe(DEFAULT_ROLE_RULES['Standard Speech']);
  });

  it('marks a Custom speaker at the saved times, and nobody else', () => {
    expect(speaker('Custom').savedTimes).toBe(true);
    // Typed back to the saved times, or saved before the grace time existed.
    expect(speaker('Custom', { green: 90, yellow: 120, red: 150 }).savedTimes).toBe(true);
    expect(speaker('Custom', byHand).savedTimes).toBeUndefined();
    expect(speaker('Custom', { ...saved.Custom, graceAfterRed: 5 }).savedTimes).toBeUndefined();
    expect(speaker('Ice Breaker').savedTimes).toBeUndefined();
  });

  it('follows an edit of the saved rules, but for times set by hand and a break', () => {
    expect(withRoleRules(speaker('Ice Breaker'), edited).rules).toBe(edited['Ice Breaker']);
    expect(withRoleRules(speaker('Custom'), edited)).toMatchObject({ rules: edited.Custom, savedTimes: true });
    for (const own of [speaker('Custom', byHand), speaker(BREAK_ROLE, deriveBreakRules(180))]) {
      expect(withRoleRules(own, { ...edited, [BREAK_ROLE]: deriveBreakRules(600) })).toBe(own);
    }
  });

  it('tells an edit of a row that leaves its role and times as they are', () => {
    // A row's copy of the saved rules may be old: what counts is what it follows.
    const row = speaker('Custom');
    expect(keepsTiming(row, { role: 'Custom', rules: edited.Custom }, edited)).toBe(true);
    expect(keepsTiming(row, { role: 'Custom', rules: row.rules }, edited)).toBe(false);
    expect(keepsTiming(speaker('Custom', byHand), { role: 'Custom', rules: { ...byHand } }, edited)).toBe(true);
    expect(keepsTiming(speaker('Ice Breaker'), { role: 'Ice Breaker' }, edited)).toBe(true);
    expect(keepsTiming(speaker(BREAK_ROLE, deriveBreakRules(180)), { role: BREAK_ROLE }, edited)).toBe(true);
    expect(keepsTiming(speaker('Ice Breaker'), { role: 'Standard Speech' }, edited)).toBe(false);
    expect(keepsTiming(undefined, { role: 'Custom' }, edited)).toBe(false);
  });

  it('returns the same speaker when nothing changes', () => {
    const ana = speaker('Ice Breaker');
    expect(withRoleRules(ana, saved)).toBe(ana);
    expect(withRoleRules(null, saved)).toBeNull();
  });
});
