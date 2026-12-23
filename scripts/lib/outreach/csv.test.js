import { describe, it, expect } from 'vitest';
import { parseCsv, toCsv } from './csv.mjs';

describe('parseCsv', () => {
  it('reads quotes, commas and line breaks inside a field, and CRLF files', () => {
    expect(parseCsv('\uFEFFname,note\r\n"Club, One","said ""hi""\nthen left"\r\n')).toEqual([{ name: 'Club, One', note: 'said "hi"\nthen left' }]);
  });

  it('stops at a broken file rather than shifting columns', () => {
    expect(() => parseCsv('a,b\n1\n')).toThrow('row 2 has 1 fields');
    expect(() => parseCsv('a,b\n"1,2\n')).toThrow('inside a quoted field');
  });
});

describe('toCsv', () => {
  it('comes back the same through parseCsv', () => {
    const rows = [{ name: 'Club, "One"', note: 'a\nb' }];
    expect(parseCsv(toCsv(['name', 'note'], rows))).toEqual(rows);
  });

  it('never writes a cell a spreadsheet would run', () => {
    expect(toCsv(['a', 'n'], [{ a: '=HYPERLINK("https://evil.test")', n: -4 }])).toBe('a,n\n"\'=HYPERLINK(""https://evil.test"")",-4\n');
  });
});
