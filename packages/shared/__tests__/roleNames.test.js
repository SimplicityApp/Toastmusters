import { roleKey, findRoleByName, roleFinder, agendaItemNeedsRole } from '../roleNames.js';
import { ROLE_OPTIONS, BREAK_ROLE } from '../timingRules.js';

// The dropdown a user with every built-in visible and two custom roles sees.
const ROLES = [...ROLE_OPTIONS, 'Keynote Speaker', 'Table Topics Master'];

describe('findRoleByName: one name, however it is written', () => {
  it('takes the same letters and digits in the same order as the same name', () => {
    const roles = ['a role separated with blank'];
    for (const written of [
      'a role separated with blank',
      'A Role Separated With Blank',
      'a-role-separated-with-blank',
      'a+role+separated+with+blank',
      'a*role*separated*with*blank',
      'a_role_separated_with_blank',
      '  a   role\tseparated  with blank  ',
      'ARoleSeparatedWithBlank',
      'AROLESEPARATEDWITHBLANK',
    ]) {
      expect([written, findRoleByName(written, roles)]).toEqual([written, 'a role separated with blank']);
    }
  });

  it('returns the role as the list spells it', () => {
    expect(findRoleByName('ICEBREAKER', ROLE_OPTIONS)).toBe('Ice Breaker');
    expect(findRoleByName('table-topics speech', ROLE_OPTIONS)).toBe('Table Topics Speech');
    expect(findRoleByName('Ah Counter', ['ah-counter'])).toBe('ah-counter');
    expect(findRoleByName('AhCounter', ['Ah Counter'])).toBe('Ah Counter');
    expect(findRoleByName('q & a', ['Q&A'])).toBe('Q&A');
  });

  it('takes nothing looser: a misspelling, another order, a missing word or an extra one is another name', () => {
    const roles = ['a role separated with blank', 'Opening Remarks'];
    expect(findRoleByName('a-role-separeted-with-blank', roles)).toBeNull();
    expect(findRoleByName('a*role*separted*with*blank', roles)).toBeNull();
    expect(findRoleByName('Remarks Opening', roles)).toBeNull();
    expect(findRoleByName('Opening', roles)).toBeNull();
    expect(findRoleByName('Opening Remarks - 2 min', roles)).toBeNull();
    expect(findRoleByName('Q and A', ['Q&A'])).toBeNull();
    // The number is part of the name.
    expect(findRoleByName('1st Speaker', ['Speaker'])).toBeNull();
    expect(findRoleByName('Speaker 1', ['Speaker'])).toBeNull();
  });

  it('keeps numbers that are written apart apart', () => {
    // "1-2min" is one to two minutes, "12min" is twelve: two roles, though the characters between differ only.
    const roles = ['1min Role', '1-2min Role', '12min Role', 'Speech 5-7'];
    expect(findRoleByName('1-2 min role', roles)).toBe('1-2min Role');
    expect(findRoleByName('1 2min ROLE', roles)).toBe('1-2min Role');
    expect(findRoleByName('12minrole', roles)).toBe('12min Role');
    expect(findRoleByName('1 min role', roles)).toBe('1min Role');
    expect(findRoleByName('speech 5 to 7', roles)).toBeNull();
    expect(findRoleByName('Speech 5–7', roles)).toBe('Speech 5-7');
    expect(findRoleByName('Speech 57', roles)).toBeNull();
    expect(roleKey('1-2min Role')).not.toBe(roleKey('12min Role'));
  });

  it('returns the first match in list order', () => {
    expect(findRoleByName('opening', ['Opening', 'OPENING'])).toBe('Opening');
    expect(findRoleByName('ah counter', ['Ah-Counter', 'ah counter', 'AhCounter'])).toBe('Ah-Counter');
  });

  it('returns null for empty text or no list, and skips empty names', () => {
    expect(findRoleByName('', ['A'])).toBeNull();
    expect(findRoleByName(' - ', ['A'])).toBeNull();
    expect(findRoleByName('A', [])).toBeNull();
    expect(findRoleByName('A', undefined)).toBeNull();
    expect(findRoleByName('A', ['', null, '!!!', 'A'])).toBe('A');
  });
});

describe('roleFinder', () => {
  it('answers as findRoleByName does, for every text against every list', () => {
    const lists = [
      ['Opening Remarks'],
      ['Table Topics Speech', 'Q&A'],
      ['Opening', 'OPENING'],
      ['', null, '!!!', 'A'],
      ['Ah-Counter', 'ah counter', 'Grammarian'],
      ['1min Role', '1-2min Role', '12min Role'],
      [],
      undefined,
    ];
    const texts = [
      'Opening Remarks', 'Remarks Opening', 'Opening', 'Opening Remarks - 2 min', 'Table-Topics Speech', 'OPENINGREMARKS',
      'Q and A', 'Q&A', 'opening', '', ' - ', 'A', 'Ah Counter', 'AH  COUNTER!', 'AhCounter', 'Counter', '1st Speaker',
      '1-2 min role', '12 min role', '1 min role', null,
    ];
    for (const list of lists) {
      const find = roleFinder(list);
      for (const text of texts) expect([list, text, find(text)]).toEqual([list, text, findRoleByName(text, list)]);
    }
  });
});

describe('agendaItemNeedsRole', () => {
  it('is false for a row whose role is listed', () => {
    expect(agendaItemNeedsRole({ role: 'Keynote Speaker' }, ROLES)).toBe(false);
    expect(agendaItemNeedsRole({ role: 'Custom' }, ROLES)).toBe(false);
  });

  it('is true for an unmatched import, a row with no role, and an old Table Topics row', () => {
    expect(agendaItemNeedsRole({ role: 'Educational Talk' }, ROLES)).toBe(true);
    expect(agendaItemNeedsRole({ role: '' }, ROLES)).toBe(true);
    expect(agendaItemNeedsRole({ role: 'Table Topics' }, ROLES)).toBe(true);
  });

  it('is true for a role that left the list', () => {
    const withoutIceBreaker = ROLES.filter((role) => role !== 'Ice Breaker');
    expect(agendaItemNeedsRole({ role: 'Ice Breaker' }, withoutIceBreaker)).toBe(true);
  });

  it('never flags a completed row or a break', () => {
    expect(agendaItemNeedsRole({ role: 'Educational Talk', completed: true }, ROLES)).toBe(false);
    expect(agendaItemNeedsRole({ role: BREAK_ROLE }, ROLES)).toBe(false);
  });

  it('is false for no item', () => {
    expect(agendaItemNeedsRole(null, ROLES)).toBe(false);
  });
});
