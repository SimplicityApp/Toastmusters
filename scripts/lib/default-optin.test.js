import { describe, it, expect } from 'vitest';
import { planDefaultOptIns } from './default-optin.mjs';

const contact = (uid, email = `${uid}@example.com`) => ({ uid, record: { email } });

describe('planDefaultOptIns', () => {
  it('writes the default yes only for contacts with an address and no answer', () => {
    const audience = {
      contacts: [contact('new'), contact('yes'), contact('no'), contact('spam'), contact('blank', null), contact('bad', 'nope')],
      optIns: new Set(['yes']),
      optOuts: new Set(['no', 'spam']),
    };
    const { writes, counts } = planDefaultOptIns(audience, 1000);
    expect(writes).toEqual([{ key: 'optin:zoom:new', value: JSON.stringify({ optedInAt: 1000, wording: '2026-12-default', default: true }) }]);
    expect(counts).toEqual({ contacts: 6, noAddress: 2, alreadyYes: 1, optedOut: 2, toWrite: 1 });
  });

  it('an opt-out beats a yes', () => {
    const { writes, counts } = planDefaultOptIns({ contacts: [contact('a')], optIns: new Set(['a']), optOuts: new Set(['a']) }, 1);
    expect(writes).toEqual([]);
    expect(counts.optedOut).toBe(1);
  });
});
