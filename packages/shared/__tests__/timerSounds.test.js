import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  SOUND_SETTINGS_KEY,
  DEFAULT_SOUND_SETTINGS,
  BREAK_TRACKS,
  CUE_PATTERNS,
  SPOKEN_CUES,
  SPOKEN_CUE_GAP_MS,
  BREAK_LOOPS,
  MUSIC_BOX_LOOP,
  breakPlaylist,
  breakTrackLabel,
  pickCueVoice,
  normalizeSoundSettings,
  getSoundSettings,
  updateSoundSettings,
  subscribeSoundSettings,
  resetSoundSettingsForTests,
  cueForStatusChange,
  shouldPlayBreakMusic,
  noteToFrequency,
  createSoundEngine,
} from '../timerSounds.js';
import { BREAK_ROLE } from '../timingRules.js';
import * as shared from '../index.js';

/** Enough of an AudioContext to record what would have sounded. */
function fakeAudioContext() {
  const param = () => ({
    value: 1,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const ctx = {
    currentTime: 0,
    state: 'running',
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    oscillators: [],
    createOscillator() {
      const osc = { frequency: param(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      ctx.oscillators.push(osc);
      return osc;
    },
    createGain() {
      return { gain: param(), connect: vi.fn(), disconnect: vi.fn() };
    },
    // The snare and hat: filtered noise.
    sampleRate: 8000,
    noiseHits: 0,
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
    createBufferSource() {
      ctx.noiseHits += 1;
      return { connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
    },
    createBiquadFilter() {
      return { frequency: param(), connect: vi.fn() };
    },
  };
  return ctx;
}

const frequencies = (ctx) => ctx.oscillators.map((o) => o.frequency.setValueAtTime.mock.calls[0][0]);

beforeEach(() => {
  localStorage.clear();
  resetSoundSettingsForTests();
});

describe('sound settings', () => {
  it('start off, so nothing sounds until asked', () => {
    expect(getSoundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(DEFAULT_SOUND_SETTINGS.cues).toBe(false);
    expect(DEFAULT_SOUND_SETTINGS.music).toBe(false);
  });

  it('save, reload and notify', () => {
    const listener = vi.fn();
    subscribeSoundSettings(listener);
    updateSoundSettings({ cues: true, volume: 0.4 });
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ cues: true, volume: 0.4 }));

    resetSoundSettingsForTests();
    expect(getSoundSettings()).toMatchObject({ cues: true, music: false, volume: 0.4 });
  });

  it('keep the same object between changes (useSyncExternalStore)', () => {
    expect(getSoundSettings()).toBe(getSoundSettings());
  });

  it('survive garbage in storage', () => {
    localStorage.setItem(SOUND_SETTINGS_KEY, '{not json');
    expect(getSoundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
  });

  it('default to the chime, one track, and none of the user\'s own', () => {
    expect(DEFAULT_SOUND_SETTINGS).toMatchObject({ cueStyle: 'chime', shuffle: false, myTracks: [] });
    expect(normalizeSoundSettings({ cueStyle: 'shout' }).cueStyle).toBe('chime');
    expect(normalizeSoundSettings({ cueStyle: 'voice' }).cueStyle).toBe('voice');
    expect(normalizeSoundSettings({ shuffle: 'yes' }).shuffle).toBe(false);
  });

  it('keep the user\'s own tracks, and a chosen one while it is listed', () => {
    const myTracks = [
      { id: 'mine-a', name: ' Walk on ' },
      { id: 'mine-a', name: 'duplicate' },
      { id: 'other', name: 'no prefix' },
      { id: 'mine-b' },
    ];
    const settings = normalizeSoundSettings({ track: 'mine-b', myTracks });
    expect(settings.myTracks).toEqual([
      { id: 'mine-a', name: 'Walk on' },
      { id: 'mine-b', name: 'My track' },
    ]);
    expect(settings.track).toBe('mine-b');
    expect(normalizeSoundSettings({ track: 'mine-gone', myTracks }).track).toBe(BREAK_TRACKS[0].id);
    const many = Array.from({ length: 15 }, (_, i) => ({ id: `mine-${i}`, name: `${i}` }));
    expect(normalizeSoundSettings({ myTracks: many }).myTracks).toHaveLength(10);
  });

  it('clamp volume and fall back from a removed track', () => {
    expect(normalizeSoundSettings({ volume: 3, track: 'gone' })).toMatchObject({
      volume: 1,
      track: BREAK_TRACKS[0].id,
    });
    expect(normalizeSoundSettings({ volume: -1 }).volume).toBe(0);
    expect(normalizeSoundSettings({ cues: 'yes' }).cues).toBe(false);
  });

  it('are exported from the package', () => {
    expect(shared.updateSoundSettings).toBe(updateSoundSettings);
  });
});

describe('cueForStatusChange', () => {
  it('chimes each step forward', () => {
    expect(cueForStatusChange('blue', 'green')).toBe('green');
    expect(cueForStatusChange('green', 'yellow')).toBe('yellow');
    expect(cueForStatusChange('yellow', 'red')).toBe('red');
  });

  it('chimes the card reached when it jumps ahead', () => {
    expect(cueForStatusChange('blue', 'red')).toBe('red');
  });

  it('stays quiet going back or standing still', () => {
    expect(cueForStatusChange('red', 'blue')).toBeNull();
    expect(cueForStatusChange('yellow', 'green')).toBeNull();
    expect(cueForStatusChange('green', 'green')).toBeNull();
  });

  it('says the colour once, twice and three times', () => {
    expect(SPOKEN_CUES).toEqual({ green: 'Green', yellow: 'Yellow, yellow', red: 'Red, red, red' });
  });

  it('gives one, two and three notes', () => {
    expect(CUE_PATTERNS.green).toHaveLength(1);
    expect(CUE_PATTERNS.yellow).toHaveLength(2);
    expect(CUE_PATTERNS.red).toHaveLength(3);
  });
});

describe('shouldPlayBreakMusic', () => {
  const base = { enabled: true, isRunning: true, role: BREAK_ROLE, status: 'green' };

  it('plays while a break counts down', () => {
    expect(shouldPlayBreakMusic(base)).toBe(true);
    expect(shouldPlayBreakMusic({ ...base, status: 'blue' })).toBe(true);
  });

  it('stops at 00:00, on pause, for a speech, or when turned off', () => {
    expect(shouldPlayBreakMusic({ ...base, status: 'red' })).toBe(false);
    expect(shouldPlayBreakMusic({ ...base, isRunning: false })).toBe(false);
    expect(shouldPlayBreakMusic({ ...base, role: 'Standard Speech' })).toBe(false);
    expect(shouldPlayBreakMusic({ ...base, enabled: false })).toBe(false);
  });
});

describe('music box loop', () => {
  it('converts note names', () => {
    expect(noteToFrequency('A4')).toBe(440);
    expect(noteToFrequency('A5')).toBe(880);
    expect(noteToFrequency('C4')).toBeCloseTo(261.63, 2);
    expect(noteToFrequency('F#4')).toBeCloseTo(369.99, 2);
  });

  it('converts flats', () => {
    expect(noteToFrequency('Bb3')).toBeCloseTo(233.08, 2);
    expect(noteToFrequency('Bb3')).toBeCloseTo(noteToFrequency('A#3'), 6);
  });

});

describe('sound engine', () => {
  afterEach(() => vi.useRealTimers());

  it('plays one rising note per step of the cue', () => {
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx });
    expect(engine.playCue('yellow', 0.5)).toBe(true);
    // Each note is a fundamental plus a quiet octave above.
    expect(frequencies(ctx)).toEqual([659.25, 1318.5, 783.99, 1567.98]);
  });

  it('is silent at volume 0 and without Web Audio', () => {
    const ctx = fakeAudioContext();
    expect(createSoundEngine({ createContext: () => ctx }).playCue('red', 0)).toBe(false);
    expect(ctx.oscillators).toHaveLength(0);
    expect(createSoundEngine({ createContext: () => null }).playCue('red', 1)).toBe(false);
  });

  it('resumes a suspended context', () => {
    const ctx = { ...fakeAudioContext(), state: 'suspended' };
    createSoundEngine({ createContext: () => ctx }).unlock();
    expect(ctx.resume).toHaveBeenCalled();
  });

  it('creates the context once', () => {
    const createContext = vi.fn(fakeAudioContext);
    const engine = createSoundEngine({ createContext });
    engine.playCue('green', 1);
    engine.playCue('red', 1);
    expect(createContext).toHaveBeenCalledTimes(1);
  });

  it('schedules the music box ahead and keeps going until stopped', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx });
    engine.startMusic('music-box', 0.5);
    const first = ctx.oscillators.length;
    expect(first).toBeGreaterThan(0);
    expect(engine.isMusicPlaying()).toBe(true);

    // Run well past one loop: notes keep coming, the loop wraps.
    const loopSeconds = MUSIC_BOX_LOOP.lengthBeats * MUSIC_BOX_LOOP.beatSeconds;
    for (let t = 0; t < loopSeconds * 1.5; t += 0.1) {
      ctx.currentTime = t;
      vi.advanceTimersByTime(100);
    }
    const notesPerLoop = MUSIC_BOX_LOOP.parts.reduce((n, part) => n + part.events.length, 0);
    expect(ctx.oscillators.length).toBeGreaterThan(notesPerLoop);

    engine.stopMusic();
    expect(engine.isMusicPlaying()).toBe(false);
    const after = ctx.oscillators.length;
    ctx.currentTime += 5;
    vi.advanceTimersByTime(5000);
    expect(ctx.oscillators.length).toBe(after);
  });

  it('does not restart a track that is already playing', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx });
    engine.startMusic('music-box', 0.5);
    const count = ctx.oscillators.length;
    engine.startMusic('music-box', 0.5);
    expect(ctx.oscillators.length).toBe(count);
    engine.stopMusic();
  });
});

describe('the built-in songs', () => {
  it('are all listed, music box first and the default', () => {
    expect(BREAK_TRACKS.map((t) => t.id)).toEqual([
      'music-box',
      'lounge-jazz',
      'lofi-chill',
      'sunny-marimba',
      'calm-ambient',
      'upbeat-pop',
      'garden-waltz',
    ]);
    expect(DEFAULT_SOUND_SETTINGS.track).toBe('music-box');
    expect(new Set(BREAK_TRACKS.map((t) => t.label)).size).toBe(BREAK_TRACKS.length);
  });

  it('have every part exactly one loop long, so the parts stay together', () => {
    for (const loop of BREAK_LOOPS) {
      for (const part of loop.parts) {
        expect({ song: loop.id, beats: part.lengthBeats }).toEqual({ song: loop.id, beats: loop.lengthBeats });
        expect(part.events.length).toBeGreaterThan(0);
        for (const event of part.events) expect(event.beat).toBeLessThan(loop.lengthBeats);
      }
    }
  });

  it('keep every note in a range laptop speakers can play and ears can bear', () => {
    for (const loop of BREAK_LOOPS) {
      for (const part of loop.parts.filter((p) => !p.drums)) {
        for (const f of part.events.flatMap((e) => e.frequencies)) {
          expect(f).toBeGreaterThan(60);
          expect(f).toBeLessThan(1400);
        }
      }
    }
  });

  it('loop for at least ten seconds, so the repeat is not wearing', () => {
    for (const loop of BREAK_LOOPS) expect(loop.lengthBeats * loop.beatSeconds).toBeGreaterThan(10);
  });
});

describe('breakPlaylist and breakTrackLabel', () => {
  const myTracks = [{ id: 'mine-1', name: 'Our club song' }];

  it('plays the one chosen track', () => {
    expect(breakPlaylist({ track: 'lofi-chill', shuffle: false, myTracks })).toEqual({
      key: 'lofi-chill',
      trackIds: ['lofi-chill'],
      shuffle: false,
    });
  });

  it('shuffles every built-in track and the user\'s own', () => {
    const playlist = breakPlaylist({ track: 'lofi-chill', shuffle: true, myTracks });
    expect(playlist.shuffle).toBe(true);
    expect(playlist.trackIds).toEqual([...BREAK_TRACKS.map((t) => t.id), 'mine-1']);
    // A new track in the list is a new selection.
    expect(breakPlaylist({ shuffle: true, myTracks: [] }).key).not.toBe(playlist.key);
  });

  it('names built-in and own tracks', () => {
    expect(breakTrackLabel('garden-waltz', myTracks)).toBe('Garden waltz');
    expect(breakTrackLabel('mine-1', myTracks)).toBe('Our club song');
    expect(breakTrackLabel('gone', myTracks)).toBe('Music box');
  });
});

describe('the spoken cue', () => {
  /** A speechSynthesis that records what it was asked to say. */
  function fakeSpeech(voices = []) {
    const said = [];
    const synth = {
      speaking: false,
      pending: false,
      getVoices: vi.fn(() => voices),
      cancel: vi.fn(),
      speak: vi.fn((u) => said.push(u)),
    };
    function Utterance(text) {
      this.text = text;
    }
    return { synth, Utterance, said };
  }

  /** Let the voice finish each word it was given, waiting out the gap after it. */
  function sayAll(speech) {
    for (let i = 0; i < 10; i += 1) {
      const last = speech.said.at(-1);
      if (!last?.onend) return;
      const before = speech.said.length;
      last.onend();
      vi.advanceTimersByTime(SPOKEN_CUE_GAP_MS);
      if (speech.said.length === before) return;
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says the colour, as often as the chime has notes', () => {
    const speech = fakeSpeech();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx, speech });
    expect(engine.playCue('green', 0.6, 'voice')).toBe(true);
    sayAll(speech);
    expect(engine.playCue('yellow', 0.6, 'voice')).toBe(true);
    sayAll(speech);
    expect(engine.playCue('red', 0.6, 'voice')).toBe(true);
    sayAll(speech);
    expect(speech.said.map((u) => u.text)).toEqual(['Green', 'Yellow', 'Yellow', 'Red', 'Red', 'Red']);
    for (const word of speech.said) expect(word).toMatchObject({ lang: 'en-US', volume: 0.6 });
    // Spoken, not chimed.
    expect(ctx.oscillators).toHaveLength(0);
  });

  it('pauses half a second after each word before the next', () => {
    expect(SPOKEN_CUE_GAP_MS).toBe(500);
    const speech = fakeSpeech();
    const engine = createSoundEngine({ createContext: fakeAudioContext, speech });
    engine.playCue('red', 1, 'voice');
    expect(speech.said.map((u) => u.text)).toEqual(['Red']);
    // Nothing more while the first word is still being said.
    vi.advanceTimersByTime(1000);
    expect(speech.said).toHaveLength(1);
    speech.said[0].onend();
    vi.advanceTimersByTime(SPOKEN_CUE_GAP_MS - 1);
    expect(speech.said).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(speech.said).toHaveLength(2);
    speech.said[1].onend();
    vi.advanceTimersByTime(SPOKEN_CUE_GAP_MS);
    expect(speech.said.map((u) => u.text)).toEqual(['Red', 'Red', 'Red']);
    // The last word waits for nothing.
    expect(speech.said[2].onend).toBeUndefined();
  });

  it('goes on to the next word when the voice never says it is done', () => {
    const speech = fakeSpeech();
    const engine = createSoundEngine({ createContext: fakeAudioContext, speech });
    engine.playCue('yellow', 1, 'voice');
    vi.advanceTimersByTime(2500 + SPOKEN_CUE_GAP_MS);
    expect(speech.said.map((u) => u.text)).toEqual(['Yellow', 'Yellow']);
    // A late `end` (or an error) does not say the word twice.
    speech.said[0].onend();
    speech.said[0].onerror();
    vi.advanceTimersByTime(5000);
    expect(speech.said).toHaveLength(2);
  });

  it('cuts off a cue still being said when the next one comes, words still to come included', () => {
    const speech = fakeSpeech();
    const engine = createSoundEngine({ createContext: fakeAudioContext, speech });
    engine.playCue('red', 1, 'voice');
    speech.synth.speaking = true;
    engine.playCue('green', 1, 'voice');
    expect(speech.synth.cancel).toHaveBeenCalledTimes(1);
    // The browser reports the cut-off word as ended or failed: no more reds.
    speech.said[0].onerror();
    speech.said[0].onend();
    vi.advanceTimersByTime(10_000);
    expect(speech.said.map((u) => u.text)).toEqual(['Red', 'Green']);

    // Between two words nothing is being said, and the next cue still stops the rest.
    speech.synth.speaking = false;
    engine.playCue('yellow', 1, 'voice');
    speech.said.at(-1).onend();
    engine.playCue('green', 1, 'voice');
    vi.advanceTimersByTime(10_000);
    expect(speech.said.map((u) => u.text)).toEqual(['Red', 'Green', 'Yellow', 'Green']);
  });

  it('speaks in an English voice', () => {
    const voices = [
      { name: 'Huihui', lang: 'zh-CN', localService: true, default: true },
      { name: 'Google US', lang: 'en-US', localService: false, default: false },
      { name: 'Zira', lang: 'en-US', localService: true, default: false },
    ];
    expect(pickCueVoice(voices).name).toBe('Zira');
    expect(pickCueVoice([{ name: 'Daniel', lang: 'en_GB', localService: true }]).name).toBe('Daniel');
    expect(pickCueVoice([voices[0]])).toBeNull();
    const speech = fakeSpeech(voices);
    createSoundEngine({ createContext: fakeAudioContext, speech }).playCue('green', 1, 'voice');
    expect(speech.said[0].voice.name).toBe('Zira');
  });

  it('chimes instead on a device that cannot speak', () => {
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx, speech: null });
    expect(engine.canSpeak()).toBe(false);
    expect(createSoundEngine({ speech: fakeSpeech() }).canSpeak()).toBe(true);
    expect(engine.playCue('yellow', 0.5, 'voice')).toBe(true);
    expect(frequencies(ctx)).toEqual([659.25, 1318.5, 783.99, 1567.98]);

    const broken = fakeSpeech();
    broken.synth.speak.mockImplementation(() => {
      throw new Error('not-allowed');
    });
    const ctx2 = fakeAudioContext();
    createSoundEngine({ createContext: () => ctx2, speech: broken }).playCue('green', 0.5, 'voice');
    expect(ctx2.oscillators.length).toBeGreaterThan(0);
  });

  it('is silent at volume 0', () => {
    const speech = fakeSpeech();
    expect(createSoundEngine({ createContext: fakeAudioContext, speech }).playCue('red', 0, 'voice')).toBe(false);
    expect(speech.said).toHaveLength(0);
  });
});

describe('break music playback', () => {
  afterEach(() => vi.useRealTimers());

  /** Advance the fake clock and the context's time together. */
  function play(ctx, seconds) {
    const end = ctx.currentTime + seconds;
    while (ctx.currentTime < end) {
      ctx.currentTime = Math.round((ctx.currentTime + 0.1) * 1000) / 1000;
      vi.advanceTimersByTime(100);
    }
  }

  /** An <audio> stand-in that records play/pause and can end or fail on cue. */
  function fakeAudio() {
    const made = [];
    const createAudio = (url) => {
      const listeners = {};
      const audio = {
        url,
        paused: true,
        play: vi.fn(() => {
          audio.paused = false;
          return Promise.resolve();
        }),
        pause: vi.fn(() => {
          audio.paused = true;
        }),
        addEventListener: (type, fn) => {
          listeners[type] = fn;
        },
        removeEventListener: (type) => {
          delete listeners[type];
        },
        fire: (type) => listeners[type]?.(),
      };
      made.push(audio);
      return audio;
    };
    return { made, createAudio };
  }

  it('plays every built-in song, with drums where it has them', () => {
    vi.useFakeTimers();
    const withDrums = BREAK_LOOPS.filter((loop) => loop.parts.some((p) => p.drums)).map((loop) => loop.id);
    expect(withDrums).toEqual(['lounge-jazz', 'lofi-chill', 'sunny-marimba', 'upbeat-pop']);
    for (const track of BREAK_TRACKS) {
      const ctx = fakeAudioContext();
      const engine = createSoundEngine({ createContext: () => ctx });
      expect(engine.startMusic(track.id, 0.5)).toBe(true);
      play(ctx, 4);
      expect({ track: track.id, notes: ctx.oscillators.length > 3, drums: ctx.noiseHits > 0 }).toEqual({
        track: track.id,
        notes: true,
        drums: withDrums.includes(track.id),
      });
      engine.stopMusic();
    }
  });

  it('says what is playing, and nothing once stopped', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx });
    const seen = [];
    engine.subscribeMusic((now) => seen.push(now?.trackId ?? null));
    expect(engine.getNowPlaying()).toBeNull();
    engine.startMusic('calm-ambient', 0.5);
    expect(engine.getNowPlaying()).toEqual({ trackId: 'calm-ambient' });
    expect(engine.getNowPlaying()).toBe(engine.getNowPlaying());
    engine.stopMusic();
    expect(engine.getNowPlaying()).toBeNull();
    expect(seen).toEqual(['calm-ambient', null]);
  });

  it('shuffles through every track, moving on after a minute and a half or so', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx, random: () => 0.5 });
    const playlist = breakPlaylist({ shuffle: true, myTracks: [] });
    engine.startMusic(playlist, 0.5);
    const order = [engine.getNowPlaying().trackId];
    for (let i = 0; i < BREAK_TRACKS.length - 1; i++) {
      const before = engine.getNowPlaying().trackId;
      // Long enough for any song's last pass to finish.
      for (let s = 0; s < 150 && engine.getNowPlaying().trackId === before; s++) play(ctx, 1);
      order.push(engine.getNowPlaying().trackId);
    }
    expect(new Set(order).size).toBe(BREAK_TRACKS.length);
    // Asking again for the same shuffle leaves it alone.
    const now = engine.getNowPlaying();
    engine.startMusic(playlist, 0.5);
    expect(engine.getNowPlaying()).toBe(now);
    engine.stopMusic();
  });

  it('never repeats a track across a reshuffle, and skips on request', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx, random: () => 0 });
    engine.startMusic({ key: 'k', trackIds: ['music-box', 'lofi-chill'], shuffle: true }, 0.5);
    const seen = [engine.getNowPlaying().trackId];
    for (let i = 0; i < 5; i++) {
      engine.skipTrack();
      seen.push(engine.getNowPlaying().trackId);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
    engine.stopMusic();
  });

  it('does not skip a single chosen track', () => {
    vi.useFakeTimers();
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx });
    engine.startMusic('upbeat-pop', 0.5);
    engine.skipTrack();
    expect(engine.getNowPlaying().trackId).toBe('upbeat-pop');
    // A single song loops on and on.
    play(ctx, 200);
    expect(engine.getNowPlaying().trackId).toBe('upbeat-pop');
    engine.stopMusic();
  });

  it('plays the user\'s own track from this computer, looped when chosen', async () => {
    const audio = fakeAudio();
    const blob = new Blob(['mp3'], { type: 'audio/mpeg' });
    const loadMyTrack = vi.fn(async () => blob);
    const revokeObjectUrl = vi.fn();
    const engine = createSoundEngine({
      createContext: fakeAudioContext,
      createAudio: audio.createAudio,
      loadMyTrack,
      createObjectUrl: () => 'blob:mine',
      revokeObjectUrl,
    });
    engine.startMusic('mine-1', 0.5);
    expect(engine.getNowPlaying()).toEqual({ trackId: 'mine-1' });
    await vi.waitFor(() => expect(audio.made).toHaveLength(1));
    expect(loadMyTrack).toHaveBeenCalledWith('mine-1');
    expect(audio.made[0]).toMatchObject({ url: 'blob:mine', loop: true, paused: false });
    expect(audio.made[0].volume).toBeCloseTo(0.3);
    engine.setMusicVolume(1);
    expect(audio.made[0].volume).toBeCloseTo(0.6);
    engine.stopMusic();
    expect(audio.made[0].paused).toBe(true);
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mine');
  });

  it('plays the music box instead of a chosen track that is gone or will not play', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const ctx = fakeAudioContext();
    const engine = createSoundEngine({ createContext: () => ctx, loadMyTrack: async () => null });
    engine.startMusic('mine-gone', 0.5);
    await vi.waitFor(() => expect(engine.getNowPlaying()).toEqual({ trackId: 'music-box' }));
    expect(ctx.oscillators.length).toBeGreaterThan(0);
    engine.stopMusic();

    const audio = fakeAudio();
    const engine2 = createSoundEngine({
      createContext: fakeAudioContext,
      createAudio: audio.createAudio,
      loadMyTrack: async () => new Blob(['?']),
      createObjectUrl: () => 'blob:bad',
      revokeObjectUrl: () => {},
    });
    engine2.startMusic('mine-bad', 0.5);
    await vi.waitFor(() => expect(audio.made).toHaveLength(1));
    audio.made[0].fire('error');
    expect(engine2.getNowPlaying()).toEqual({ trackId: 'music-box' });
    engine2.stopMusic();
  });

  it('in shuffle, plays a file once and moves on when it ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const audio = fakeAudio();
    const engine = createSoundEngine({
      createContext: fakeAudioContext,
      createAudio: audio.createAudio,
      loadMyTrack: async () => new Blob(['mp3']),
      createObjectUrl: () => 'blob:mine',
      revokeObjectUrl: () => {},
      // Shuffled order: mine-1 first.
      random: () => 0,
    });
    engine.startMusic({ key: 's', trackIds: ['music-box', 'mine-1'], shuffle: true }, 0.5);
    expect(engine.getNowPlaying()).toEqual({ trackId: 'mine-1' });
    await vi.waitFor(() => expect(audio.made).toHaveLength(1));
    expect(audio.made[0].loop).toBe(false);
    audio.made[0].fire('ended');
    expect(engine.getNowPlaying()).toEqual({ trackId: 'music-box' });
    engine.stopMusic();
  });

  it('stops a track still loading when the music stops', async () => {
    const audio = fakeAudio();
    let release;
    const engine = createSoundEngine({
      createContext: fakeAudioContext,
      createAudio: audio.createAudio,
      loadMyTrack: () => new Promise((resolve) => (release = resolve)),
      createObjectUrl: () => 'blob:late',
      revokeObjectUrl: () => {},
    });
    engine.startMusic('mine-1', 0.5);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    engine.stopMusic();
    release(new Blob(['mp3']));
    await new Promise((r) => setTimeout(r, 0));
    expect(audio.made).toHaveLength(0);
  });
});
