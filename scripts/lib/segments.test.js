import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSegment, segmentsDir } from './segments.mjs';

let dir;
const put = (text) => writeFileSync(join(dir, 'early.txt'), text);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'segments-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a segment', () => {
  it('is a list of Zoom user ids, as typed or as PostHog exports them', () => {
    put('u1\r\nzoom:u-2\n\n  u_3  \nu1\n');
    expect(readSegment('early', dir)).toEqual(new Set(['u1', 'u-2', 'u_3']));
  });

  it('stops the campaign rather than widen it when the list is missing, empty or something else', () => {
    expect(() => readSegment('early', dir)).toThrow(`one per line, in ${join(dir, 'early.txt')}`);
    put('\n \n');
    expect(() => readSegment('early', dir)).toThrow('is empty');
    put('u1\nsomeone@example.com\n');
    // The line itself is not repeated: it may be someone's address.
    expect(() => readSegment('early', dir)).toThrow(/entry 2 is something else\.$/);
    expect(() => readSegment('../early', dir)).toThrow('Not a segment name');
  });

  it('lives outside the repository', () => {
    expect(segmentsDir({}, '/Users/sam')).toBe('/Users/sam/Library/Application Support/Toastmusters/segments');
    expect(segmentsDir({ ANNOUNCE_SEGMENTS_DIR: ' /tmp/lists ' }, '/Users/sam')).toBe('/tmp/lists');
  });
});
