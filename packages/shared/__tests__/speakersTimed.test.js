import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { countSpeakerTimed } from '../speakersTimed.js';
import { clearReports } from '../storage.js';
import { SYNCED_KEYS } from '../profileMerge.js';
import { SETTINGS_MOVE_KEYS } from '../settingsMove.js';
import { BREAK_ROLE } from '../timingRules.js';

const KEY = 'toastmaster_speakers_timed';
const MORNING = new Date(2027, 0, 5, 9, 0);

/** A START in one meeting, unless the test says otherwise. */
const start = (name, { role = 'Standard Speech', meetingId = 'meeting-1', now = MORNING } = {}) =>
  countSpeakerTimed({ name, role, meetingId, now });

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('countSpeakerTimed', () => {
  it('counts each different speaker of the meeting', () => {
    expect(start('Alice')).toEqual({ speaker_named: true, speakers_timed: 1 });
    expect(start('Bob')).toEqual({ speaker_named: true, speakers_timed: 2 });
    expect(start('Carol')).toEqual({ speaker_named: true, speakers_timed: 3 });
  });

  it('counts a speaker once, however often they are started or however the name is typed', () => {
    start('Alice Martin');
    expect(start('Alice Martin').speakers_timed).toBe(1);
    expect(start('  alice   MARTIN ').speakers_timed).toBe(1);
    // The same accented name, typed on two keyboards.
    start('Zoé');
    expect(start('Zoé').speakers_timed).toBe(2);
  });

  it('reports a start without a name apart, and leaves the count alone', () => {
    expect(start('')).toEqual({ speaker_named: false, speakers_timed: 0 });
    start('Alice');
    expect(start('   ')).toEqual({ speaker_named: false, speakers_timed: 1 });
    expect(start(undefined)).toEqual({ speaker_named: false, speakers_timed: 1 });
  });

  it('says nothing about a break, which has no speaker', () => {
    start('Alice');
    expect(start('Coffee', { role: BREAK_ROLE })).toEqual({});
    expect(start('Bob').speakers_timed).toBe(2);
  });

  it('starts again in another meeting, and forgets the names of the last one', () => {
    start('Alice');
    start('Bob');
    expect(start('Carol', { meetingId: 'meeting-2' }).speakers_timed).toBe(1);
    expect(localStorage.getItem(KEY)).not.toMatch(/alice|bob/i);
  });

  it('keeps counting a meeting that runs past midnight', () => {
    start('Alice', { now: new Date(2027, 0, 5, 23, 50) });
    expect(start('Bob', { now: new Date(2027, 0, 6, 0, 10) }).speakers_timed).toBe(2);
  });

  it('counts by day where there is no meeting to go by', () => {
    const noMeeting = { meetingId: null };
    start('Alice', noMeeting);
    expect(start('Bob', { ...noMeeting, now: new Date(2027, 0, 5, 20, 0) }).speakers_timed).toBe(2);
    expect(start('Bob', { ...noMeeting, now: new Date(2027, 0, 6, 9, 0) }).speakers_timed).toBe(1);
  });

  it('still answers when the device cannot store anything', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(start('Alice')).toEqual({ speaker_named: true, speakers_timed: 1 });
  });

  it.each(['not json', 'null', '[]', '{"scope":"meeting:meeting-1"}', '{"scope":"meeting:meeting-1","names":"x"}'])(
    'starts from nothing when the stored record is unusable: %s',
    (stored) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      localStorage.setItem(KEY, stored);
      expect(start('Alice').speakers_timed).toBe(1);
    },
  );

  it('keeps the names on this device: never synced, never moved, gone with the reports', () => {
    start('Alice');
    expect(localStorage.getItem(KEY)).toMatch(/alice/);
    expect(SYNCED_KEYS).not.toContain(KEY);
    expect(SETTINGS_MOVE_KEYS).not.toContain(KEY);
    clearReports();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
