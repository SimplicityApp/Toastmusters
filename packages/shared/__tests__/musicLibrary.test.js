import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import {
  MAX_MY_TRACKS,
  getSoundSettings,
  resetSoundSettingsForTests,
  updateSoundSettings,
} from '../timerSounds.js';
import {
  MY_TRACK_MAX_BYTES,
  MyTrackError,
  addMyTrack,
  isAudioFile,
  loadMyTrack,
  pruneMyTracks,
  removeMyTrack,
  resetMusicLibraryForTests,
  trackNameFromFile,
} from '../musicLibrary.js';
import * as shared from '../index.js';

const playable = () => Promise.resolve();
const mp3 = (name = 'Morning walk.mp3', bytes = 'ID3-audio') => new NodeFile([bytes], name, { type: 'audio/mpeg' });

beforeEach(() => {
  localStorage.clear();
  resetSoundSettingsForTests();
  resetMusicLibraryForTests();
  globalThis.indexedDB = new IDBFactory();
  // fake-indexeddb's structured clone does not recognize jsdom's Blob; Node's
  // round-trips. Browsers are fine.
  globalThis.Blob = NodeBlob;
});

describe('addMyTrack', () => {
  it('keeps the file on this computer and lists it by name', async () => {
    const track = await addMyTrack(mp3(), { probe: playable });
    expect(track).toEqual({ id: expect.stringMatching(/^mine-/), name: 'Morning walk' });
    expect(getSoundSettings().myTracks).toEqual([track]);
    const blob = await loadMyTrack(track.id);
    expect(blob.type).toBe('audio/mpeg');
    expect(await blob.text()).toBe('ID3-audio');
  });

  it('survives a reload', async () => {
    const track = await addMyTrack(mp3(), { probe: playable });
    resetSoundSettingsForTests();
    resetMusicLibraryForTests();
    expect(getSoundSettings().myTracks).toEqual([track]);
    expect(await loadMyTrack(track.id)).not.toBeNull();
  });

  it('refuses what is not music, too big, or one too many', async () => {
    await expect(addMyTrack(new NodeFile(['x'], 'notes.pdf', { type: 'application/pdf' }), { probe: playable }))
      .rejects.toMatchObject({ code: 'not-audio' });
    const big = { name: 'long.mp3', type: 'audio/mpeg', size: MY_TRACK_MAX_BYTES + 1 };
    await expect(addMyTrack(big, { probe: playable })).rejects.toMatchObject({ code: 'too-big' });
    updateSoundSettings({
      myTracks: Array.from({ length: MAX_MY_TRACKS }, (_, i) => ({ id: `mine-${i}`, name: `${i}` })),
    });
    await expect(addMyTrack(mp3(), { probe: playable })).rejects.toMatchObject({ code: 'too-many' });
  });

  it('refuses a file this browser cannot play, and stores nothing', async () => {
    const probe = () => Promise.reject(new MyTrackError('unplayable'));
    const error = await addMyTrack(mp3('weird.mp3'), { probe }).catch((e) => e);
    expect(error).toBeInstanceOf(MyTrackError);
    expect(error.message).toMatch(/can't be played here/);
    expect(getSoundSettings().myTracks).toEqual([]);
  });

  it('says so when this computer will not store it', async () => {
    globalThis.indexedDB = undefined;
    await expect(addMyTrack(mp3(), { probe: playable })).rejects.toMatchObject({ code: 'storage' });
    expect(getSoundSettings().myTracks).toEqual([]);
  });
});

describe('removeMyTrack and pruneMyTracks', () => {
  it('forgets the track and its file; a chosen track falls back to the default', async () => {
    const track = await addMyTrack(mp3(), { probe: playable });
    updateSoundSettings({ track: track.id });
    expect(getSoundSettings().track).toBe(track.id);
    await removeMyTrack(track.id);
    expect(getSoundSettings().myTracks).toEqual([]);
    expect(getSoundSettings().track).toBe('music-box');
    expect(await loadMyTrack(track.id)).toBeNull();
  });

  it('clears files no track points at', async () => {
    const keep = await addMyTrack(mp3('keep.mp3'), { probe: playable });
    const orphan = await addMyTrack(mp3('orphan.mp3'), { probe: playable });
    updateSoundSettings({ myTracks: [keep] });
    await pruneMyTracks();
    expect(await loadMyTrack(keep.id)).not.toBeNull();
    expect(await loadMyTrack(orphan.id)).toBeNull();
  });
});

describe('file helpers', () => {
  it('name a track after its file', () => {
    expect(trackNameFromFile('02 - Club anthem.m4a')).toBe('02 - Club anthem');
    expect(trackNameFromFile('.mp3')).toBe('My track');
    expect(trackNameFromFile('x'.repeat(100) + '.mp3')).toHaveLength(80);
  });

  it('know audio by type or, without one, by extension', () => {
    expect(isAudioFile({ name: 'a.bin', type: 'audio/ogg' })).toBe(true);
    expect(isAudioFile({ name: 'song.M4A', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'video.mov', type: 'video/quicktime' })).toBe(false);
    expect(isAudioFile(null)).toBe(false);
  });

  it('are exported from the package', () => {
    expect(shared.addMyTrack).toBe(addMyTrack);
    expect(shared.loadMyTrack).toBe(loadMyTrack);
  });
});

vi.restoreAllMocks();
