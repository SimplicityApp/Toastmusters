/**
 * Timer sounds (Pro): a cue when the card changes (a chime, or a voice saying
 * the colour), and music during a break.
 *
 * Everything plays on the timer's own computer. No Zoom Apps API puts sound
 * into the meeting, so the speaker hears a cue only when the timer shares
 * their computer's sound, or when the speaker is in the same room. The
 * settings modal says so.
 *
 * The chime is synthesized with Web Audio rather than shipped as a file, so it
 * costs nothing to load and can never be missing. The voice is the computer's
 * own speech synthesis; where there is none, the chime plays instead. Break
 * music is a synthesized song (breakMusic.js), a licensed audio file under
 * public/music/, or a track the user added, kept on this computer
 * (musicLibrary.js).
 */

import { BREAK_ROLE } from './timingRules.js';
import { BREAK_SONGS } from './breakMusic.js';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Not routed through storage.js's persist(): these are per-device (the sound
// comes out of this machine's speakers) and must not follow the user to
// another computer through profile sync. The user's own tracks are per-device
// for the same reason, and because their files never leave this computer.
export const SOUND_SETTINGS_KEY = 'toastmaster_sound_settings';

/**
 * Built-in break music. A `synth` track is a song from breakMusic.js; a `file`
 * track would be an audio file under the app's public/music/ folder (only add
 * one whose licence allows commercial use, and note the licence beside it).
 */
export const BREAK_TRACKS = Object.freeze(
  BREAK_SONGS.map(({ id, label }) => Object.freeze({ id, label, kind: 'synth' })),
);

export const DEFAULT_BREAK_TRACK_ID = BREAK_TRACKS[0].id;

/** The user's own tracks have ids with this prefix; the files live in IndexedDB. */
export const MY_TRACK_PREFIX = 'mine-';
export const MAX_MY_TRACKS = 10;

/** How the card change sounds. */
export const CUE_STYLES = Object.freeze(['chime', 'voice']);

/** What the voice says at each card: the colour, once, twice, three times. */
export const SPOKEN_CUES = Object.freeze({
  green: 'Green',
  yellow: 'Yellow, yellow',
  red: 'Red, red, red',
});

/**
 * The silence after each word of a spoken cue before the next ("Yellow …
 * yellow"). Said as one sentence, the comma left 50 to 120 ms between the
 * words (the Mac's own voice), too quick to count them by; each word said on
 * its own brings about that much silence with it, so this adds half a second.
 */
export const SPOKEN_CUE_GAP_MS = 500;

// A voice that never reports a word as said (an engine that drops `end`) still
// goes on to the next word after this long. One word takes about half a second.
const SPOKEN_WORD_TIMEOUT_MS = 2500;

/** A spoken cue's words, each said on its own: 'Red, red, red' → ['Red', 'Red', 'Red']. */
function cueWords(text) {
  return text
    .split(',')
    .map((word) => word.trim())
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1));
}

const NO_TRACKS = Object.freeze([]);

// Off by default: nothing should start beeping at someone who did not ask.
export const DEFAULT_SOUND_SETTINGS = Object.freeze({
  cues: false,
  cueStyle: 'chime',
  music: false,
  track: DEFAULT_BREAK_TRACK_ID,
  shuffle: false,
  volume: 0.7,
  myTracks: NO_TRACKS,
});

function normalizeMyTracks(value) {
  if (!Array.isArray(value)) return NO_TRACKS;
  const seen = new Set();
  const tracks = [];
  for (const track of value) {
    if (tracks.length === MAX_MY_TRACKS) break;
    const id = track?.id;
    if (typeof id !== 'string' || !id.startsWith(MY_TRACK_PREFIX) || seen.has(id)) continue;
    seen.add(id);
    const name = typeof track.name === 'string' ? track.name.trim().slice(0, 80) : '';
    tracks.push(Object.freeze({ id, name: name || 'My track' }));
  }
  return tracks.length ? Object.freeze(tracks) : NO_TRACKS;
}

export function normalizeSoundSettings(value) {
  if (!value || typeof value !== 'object') return DEFAULT_SOUND_SETTINGS;
  const volume = Number(value.volume);
  const myTracks = normalizeMyTracks(value.myTracks);
  const trackExists =
    BREAK_TRACKS.some((t) => t.id === value.track) || myTracks.some((t) => t.id === value.track);
  return Object.freeze({
    cues: value.cues === true,
    cueStyle: CUE_STYLES.includes(value.cueStyle) ? value.cueStyle : DEFAULT_SOUND_SETTINGS.cueStyle,
    music: value.music === true,
    // A track that was removed falls back to the default rather than silence.
    track: trackExists ? value.track : DEFAULT_BREAK_TRACK_ID,
    shuffle: value.shuffle === true,
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_SOUND_SETTINGS.volume,
    myTracks,
  });
}

let currentSettings = null;
const settingsListeners = new Set();

/** The saved settings; the same object until they change (useSyncExternalStore). */
export function getSoundSettings() {
  if (currentSettings) return currentSettings;
  try {
    currentSettings = normalizeSoundSettings(JSON.parse(localStorage.getItem(SOUND_SETTINGS_KEY)));
  } catch {
    currentSettings = DEFAULT_SOUND_SETTINGS;
  }
  return currentSettings;
}

/** Merge a change into the settings, save it and notify subscribers. */
export function updateSoundSettings(patch) {
  currentSettings = normalizeSoundSettings({ ...getSoundSettings(), ...patch });
  try {
    localStorage.setItem(SOUND_SETTINGS_KEY, JSON.stringify(currentSettings));
  } catch {
    // Storage full or blocked: the setting still holds for this session.
  }
  for (const listener of settingsListeners) {
    try {
      listener(currentSettings);
    } catch {
      // One bad subscriber must not stop the others hearing about it.
    }
  }
  return currentSettings;
}

/**
 * @param {(settings: Object) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribeSoundSettings(listener) {
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
}

/** Test seam. */
export function resetSoundSettingsForTests() {
  currentSettings = null;
  settingsListeners.clear();
}

/** A track's name for the settings and the "now playing" line. */
export function breakTrackLabel(trackId, myTracks = NO_TRACKS) {
  return (
    BREAK_TRACKS.find((t) => t.id === trackId)?.label ??
    myTracks.find((t) => t.id === trackId)?.name ??
    BREAK_TRACKS[0].label
  );
}

/**
 * What the break plays: the one chosen track, or every track (built-in and
 * the user's own) in a random order. `key` names the selection, so asking for
 * the same one again while it plays does not restart it.
 *
 * @returns {{key: string, trackIds: string[], shuffle: boolean}}
 */
export function breakPlaylist({ track, shuffle, myTracks = NO_TRACKS }) {
  if (!shuffle) return { key: track, trackIds: [track], shuffle: false };
  const trackIds = [...BREAK_TRACKS.map((t) => t.id), ...myTracks.map((t) => t.id)];
  return { key: `shuffle:${trackIds.join(',')}`, trackIds, shuffle: true };
}

// ---------------------------------------------------------------------------
// When to play
// ---------------------------------------------------------------------------

// One rising note per step, so a speaker can tell the card without looking:
// one note at green, two at yellow, three at red.
export const CUE_PATTERNS = Object.freeze({
  green: Object.freeze([659.25]),
  yellow: Object.freeze([659.25, 783.99]),
  red: Object.freeze([659.25, 783.99, 1046.5]),
});

const STATUS_ORDER = ['blue', 'green', 'yellow', 'red'];

/**
 * The cue for a card change, or null. Only a step forward sounds: a reset back
 * to blue, or rules edited so the card moves back, is not news to a speaker.
 *
 * @param {string} previous
 * @param {string} next
 * @returns {'green'|'yellow'|'red'|null}
 */
export function cueForStatusChange(previous, next) {
  if (!(next in CUE_PATTERNS)) return null;
  return STATUS_ORDER.indexOf(next) > STATUS_ORDER.indexOf(previous) ? next : null;
}

/**
 * Break music plays while a break is counting down, and stops when it reaches
 * 00:00 (red) so the silence itself says the break is over.
 */
export function shouldPlayBreakMusic({ enabled, isRunning, role, status }) {
  return Boolean(enabled && isRunning && role === BREAK_ROLE && status !== 'red');
}

// ---------------------------------------------------------------------------
// Songs: note names to events
// ---------------------------------------------------------------------------

const NOTE_OFFSETS = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };

/** 'A4' → 440. Sharps as 'F#4', flats as 'Bb3'. */
export function noteToFrequency(name) {
  const match = /^([A-G])([#b]?)(\d)$/.exec(name);
  if (!match) throw new Error(`Bad note: ${name}`);
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  const semitones = NOTE_OFFSETS[match[1]] + accidental + (Number(match[3]) - 4) * 12;
  return 440 * 2 ** (semitones / 12);
}

/** A part's notes as {frequencies, beat, beats} events from beat 0; rests leave gaps. */
function toNoteEvents(notes) {
  let beat = 0;
  const events = [];
  for (const [pitch, beats] of notes) {
    if (pitch !== '-') {
      events.push(Object.freeze({ frequencies: pitch.split(' ').map(noteToFrequency), beat, beats }));
    }
    beat += beats;
  }
  return { events, lengthBeats: beat };
}

/** A drum part's one-bar lanes, repeated over the song, as {kind, beat} events. */
function toDrumEvents({ beatsPerBar, stepsPerBeat, lanes }, lengthBeats) {
  const events = [];
  for (let bar = 0; bar * beatsPerBar < lengthBeats; bar++) {
    for (const [kind, pattern] of Object.entries(lanes)) {
      [...pattern].forEach((step, i) => {
        if (step === 'x') events.push(Object.freeze({ kind, beat: bar * beatsPerBar + i / stepsPerBeat }));
      });
    }
  }
  events.sort((a, b) => a.beat - b.beat);
  return { events, lengthBeats: Math.ceil(lengthBeats / beatsPerBar) * beatsPerBar };
}

/**
 * Every built-in song, ready to schedule: each part's events in time order and
 * the length it adds up to (which must be the song's lengthBeats).
 */
export const BREAK_LOOPS = Object.freeze(
  BREAK_SONGS.map((song) =>
    Object.freeze({
      id: song.id,
      beatSeconds: 60 / song.bpm,
      lengthBeats: song.lengthBeats,
      parts: song.parts.map((part) => {
        const { events, lengthBeats } = part.drums
          ? toDrumEvents(part.drums, song.lengthBeats)
          : toNoteEvents(part.notes);
        return Object.freeze({ voice: part.voice, drums: Boolean(part.drums), events, lengthBeats });
      }),
    }),
  ),
);

/** The music box, the first and default song. */
export const MUSIC_BOX_LOOP = BREAK_LOOPS[0];

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

// Loudness at volume 1. Kept well under full scale: a chime should be heard,
// not jump out of the speakers.
const CUE_LEVEL = 0.22;
const MUSIC_LEVEL = 0.35;
// A track from a file is mastered near full scale; this keeps it about as loud
// as the synthesized songs.
const FILE_MUSIC_LEVEL = 0.6;
const SCHEDULE_AHEAD_SECONDS = 0.4;
const SCHEDULER_INTERVAL_MS = 100;
const FADE_SECONDS = 0.4;
// In shuffle, a looping song plays about this long before the next track.
const SHUFFLE_SONG_SECONDS = 90;

function defaultCreateContext() {
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

function defaultSpeech() {
  const synth = globalThis.speechSynthesis;
  const Utterance = globalThis.SpeechSynthesisUtterance;
  return synth && Utterance ? { synth, Utterance } : null;
}

/**
 * The voice for the spoken cue: an English one, preferring the system default
 * and voices that run on the device (no network, so no delay). Null leaves the
 * choice to the browser.
 */
export function pickCueVoice(voices) {
  const english = (voices || []).filter((v) => /^en([-_]|$)/i.test(v.lang || ''));
  return (
    english.find((v) => v.default && v.localService) ||
    english.find((v) => /^en[-_]US$/i.test(v.lang) && v.localService) ||
    english.find((v) => v.localService) ||
    english[0] ||
    null
  );
}

/**
 * One enveloped note. By default a quick attack and an exponential decay (a
 * plucked or struck sound); with `sustain`, it holds at its peak until the end
 * and then fades over `release` (a pad).
 */
function playTone(ctx, destination, { frequency, start, duration, peak, type = 'sine', attack = 0.015, sustain = false, release = 0 }) {
  if (!(peak > 0)) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  let end = start + duration;
  if (sustain) {
    const hold = start + Math.max(attack, duration);
    gain.gain.linearRampToValueAtTime(peak, start + attack);
    gain.gain.setValueAtTime(peak, hold);
    end = hold + Math.max(0.05, release);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
  } else {
    gain.gain.exponentialRampToValueAtTime(peak, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
  }
  osc.connect(gain);
  gain.connect(destination);
  osc.start(start);
  osc.stop(end + 0.05);
}

// One short buffer of white noise per AudioContext, for the snare and hat.
const noiseBuffers = new WeakMap();
function noiseBuffer(ctx) {
  if (!ctx.createBuffer || !ctx.createBufferSource || !ctx.createBiquadFilter) return null;
  if (!noiseBuffers.has(ctx)) {
    const rate = ctx.sampleRate || 44100;
    const buffer = ctx.createBuffer(1, Math.floor(rate * 0.3), rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ctx, buffer);
  }
  return noiseBuffers.get(ctx);
}

/** A kick (a falling sine), or a snare or hat (filtered noise). */
function playDrum(ctx, destination, kind, start, peak) {
  if (!(peak > 0)) return;
  if (kind === 'kick') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, start);
    osc.frequency.exponentialRampToValueAtTime(48, start + 0.12);
    gain.gain.setValueAtTime(peak, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(start);
    osc.stop(start + 0.35);
    return;
  }
  const buffer = noiseBuffer(ctx);
  if (!buffer) return;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = kind === 'hat' ? 'highpass' : 'bandpass';
  filter.frequency.setValueAtTime(kind === 'hat' ? 7000 : 1800, start);
  const gain = ctx.createGain();
  const length = kind === 'hat' ? 0.05 : 0.16;
  gain.gain.setValueAtTime(peak, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(destination);
  source.start(start);
  source.stop(start + length + 0.02);
}

/** One note or chord of a part, in its voice. A chord shares the voice's loudness. */
function playNoteEvent(ctx, destination, voice, event, start, beatSeconds) {
  let duration = Math.max(voice.minSeconds ?? 0.25, event.beats * beatSeconds * (voice.gate ?? 0.9));
  if (voice.maxSeconds) duration = Math.min(voice.maxSeconds, duration);
  const peak = voice.peak / Math.sqrt(event.frequencies.length);
  const shape = { type: voice.type, attack: voice.attack, sustain: voice.sustain, release: voice.release };
  for (const frequency of event.frequencies) {
    playTone(ctx, destination, { ...shape, frequency, start, duration, peak });
    if (voice.harmonic) {
      playTone(ctx, destination, {
        ...shape,
        frequency: frequency * voice.harmonic.ratio,
        start,
        duration: duration * 0.6,
        peak: peak * voice.harmonic.level,
      });
    }
  }
}

/** Fisher-Yates, with the random source injectable for tests. */
function shuffled(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Plays cues and break music. Creates its AudioContext on first use, which
 * should follow a click (Start) so the browser lets it make sound.
 *
 * @param {Object} [options]
 * @param {() => AudioContext|null} [options.createContext]
 * @param {(url: string) => HTMLAudioElement} [options.createAudio]
 * @param {(file: string) => string} [options.resolveTrackUrl] - a file track's URL
 * @param {(id: string) => Promise<Blob|null>} [options.loadMyTrack] - a user's own track
 * @param {{synth: SpeechSynthesis, Utterance: Function}|null} [options.speech]
 * @param {() => number} [options.random] - for the shuffle order
 */
export function createSoundEngine({
  createContext = defaultCreateContext,
  createAudio = (url) => new Audio(url),
  resolveTrackUrl = (file) => file,
  loadMyTrack = async () => null,
  speech = defaultSpeech(),
  random = Math.random,
  createObjectUrl = (blob) => URL.createObjectURL(blob),
  revokeObjectUrl = (url) => URL.revokeObjectURL(url),
} = {}) {
  let ctx;
  // The break music now playing: the playlist, the shuffle queue, and the
  // player for the current track ({stop(), setVolume(v)}).
  let music = null;
  // What the "now playing" line shows: {trackId} or null. A new object only
  // when it changes (useSyncExternalStore).
  let nowPlaying = null;
  const musicListeners = new Set();
  // The spoken cue being said. Its words go out one at a time with a pause
  // between them, so a newer cue must also stop the words still to come.
  let spoken = null;

  function stopSpokenCue() {
    if (!spoken) return;
    spoken.stopped = true;
    clearTimeout(spoken.gap);
    clearTimeout(spoken.watchdog);
    spoken = null;
  }

  function context() {
    if (ctx === undefined) {
      try {
        ctx = createContext();
      } catch {
        ctx = null;
      }
    }
    if (ctx && ctx.state === 'suspended') ctx.resume?.().catch(() => {});
    return ctx;
  }

  function setNowPlaying(trackId) {
    if ((nowPlaying?.trackId ?? null) === trackId) return;
    nowPlaying = trackId ? Object.freeze({ trackId }) : null;
    for (const listener of musicListeners) {
      try {
        listener(nowPlaying);
      } catch {
        // A bad subscriber must not stop the music.
      }
    }
  }

  /**
   * Schedule a song a little ahead of time on a timer. Loops until stopped,
   * or for `loops` passes and then calls onEnd once the last note is done.
   */
  function startSynth(ac, loop, volume, { loops = Infinity, onEnd } = {}) {
    const out = ac.createGain();
    out.gain.setValueAtTime(volume * MUSIC_LEVEL, ac.currentTime);
    out.connect(ac.destination);
    const loopSeconds = loop.lengthBeats * loop.beatSeconds;
    let loopStart = ac.currentTime + 0.05;
    let loopsStarted = 1;
    let finishing = false;
    // The next event to schedule in each part, carried across ticks.
    const cursors = loop.parts.map(() => 0);
    let timer = null;

    function tick() {
      if (finishing) {
        // The last pass is scheduled; hand over once it has played out.
        if (ac.currentTime >= loopStart) {
          clearInterval(timer);
          timer = null;
          onEnd?.();
        }
        return;
      }
      const horizon = ac.currentTime + SCHEDULE_AHEAD_SECONDS;
      let allScheduled = true;
      loop.parts.forEach((part, i) => {
        while (cursors[i] < part.events.length) {
          const event = part.events[cursors[i]];
          const at = loopStart + event.beat * loop.beatSeconds;
          if (at > horizon) break;
          if (part.drums) playDrum(ac, out, event.kind, at, part.voice.levels[event.kind]);
          else playNoteEvent(ac, out, part.voice, event, at, loop.beatSeconds);
          cursors[i] += 1;
        }
        if (cursors[i] < part.events.length) allScheduled = false;
      });
      // Every part is exactly one loop long; once all have run out, the next
      // pass starts one loop later.
      if (allScheduled) {
        loopStart += loopSeconds;
        if (loopsStarted >= loops) {
          finishing = true;
          return;
        }
        loopsStarted += 1;
        cursors.fill(0);
      }
    }

    tick();
    timer = setInterval(tick, SCHEDULER_INTERVAL_MS);
    return {
      stop() {
        if (timer) clearInterval(timer);
        timer = null;
        const now = ac.currentTime;
        out.gain.cancelScheduledValues(now);
        out.gain.setValueAtTime(out.gain.value, now);
        out.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
        setTimeout(() => out.disconnect(), FADE_SECONDS * 1000 + 100);
      },
      setVolume(v) {
        out.gain.setValueAtTime(v * MUSIC_LEVEL, ac.currentTime);
      },
    };
  }

  /** Play an audio file: looped, or once and then onEnd. onFail if it cannot play. */
  function startFile(url, volume, { loop, onEnd, onFail }) {
    const audio = createAudio(url);
    audio.loop = loop;
    audio.volume = volume * FILE_MUSIC_LEVEL;
    const ended = () => onEnd?.();
    const failed = () => onFail?.();
    audio.addEventListener?.('ended', ended);
    audio.addEventListener?.('error', failed);
    const playing = audio.play();
    // NotAllowedError (no click yet) and AbortError (stopped while starting)
    // are not the file's fault; anything else means it cannot play here.
    if (playing?.catch) {
      playing.catch((error) => {
        if (error?.name === 'NotSupportedError') failed();
      });
    }
    return {
      stop() {
        audio.removeEventListener?.('ended', ended);
        audio.removeEventListener?.('error', failed);
        audio.pause();
      },
      setVolume(v) {
        audio.volume = v * FILE_MUSIC_LEVEL;
      },
    };
  }

  /** A user's track: read the file from this computer, then play it. */
  function startMyTrack(trackId, volume, options) {
    let stopped = false;
    let player = null;
    let url = null;
    let level = volume;
    Promise.resolve()
      .then(() => loadMyTrack(trackId))
      .then((blob) => {
        if (stopped) return;
        if (!blob) {
          options.onFail?.();
          return;
        }
        url = createObjectUrl(blob);
        player = startFile(url, level, options);
      })
      .catch(() => {
        if (!stopped) options.onFail?.();
      });
    return {
      stop() {
        stopped = true;
        player?.stop();
        if (url) revokeObjectUrl(url);
      },
      setVolume(v) {
        level = v;
        player?.setVolume(v);
      },
    };
  }

  /** A player for one track, or null when it cannot play at all. */
  function startTrack(trackId, volume, { loop, onEnd, onFail }) {
    if (trackId.startsWith(MY_TRACK_PREFIX)) return startMyTrack(trackId, volume, { loop, onEnd, onFail });
    const track = BREAK_TRACKS.find((t) => t.id === trackId) ?? BREAK_TRACKS[0];
    if (track.kind === 'file') return startFile(resolveTrackUrl(track.file), volume, { loop, onEnd, onFail });
    const ac = context();
    if (!ac) return null;
    const songLoop = BREAK_LOOPS.find((l) => l.id === track.id);
    const loopSeconds = songLoop.lengthBeats * songLoop.beatSeconds;
    const loops = loop ? Infinity : Math.max(1, Math.round(SHUFFLE_SONG_SECONDS / loopSeconds));
    return startSynth(ac, songLoop, volume, { loops, onEnd });
  }

  function nextTrackId(session) {
    if (!session.shuffle) return session.trackIds.find((id) => !session.failed.has(id)) ?? null;
    session.queue = session.queue.filter((id) => !session.failed.has(id));
    if (session.queue.length === 0) {
      session.queue = shuffled(session.trackIds.filter((id) => !session.failed.has(id)), random);
      // Never the same track twice in a row across a reshuffle.
      if (session.queue.length > 1 && session.queue[0] === session.lastId) session.queue.push(session.queue.shift());
    }
    return session.queue.shift() ?? null;
  }

  /** Start the session's next track; false when nothing in it can play. */
  function playNext(session) {
    if (music !== session) return false;
    session.player?.stop();
    session.player = null;
    const trackId = nextTrackId(session);
    if (!trackId) {
      music = null;
      setNowPlaying(null);
      return false;
    }
    session.lastId = trackId;
    let player = null;
    const isCurrent = () => music === session && session.player === player;
    const onEnd = () => {
      if (isCurrent()) playNext(session);
    };
    const onFail = () => {
      if (!isCurrent()) return;
      session.failed.add(trackId);
      // One chosen track that will not play gives way to the default song,
      // so the break is not silent.
      if (!session.shuffle && !session.failed.has(DEFAULT_BREAK_TRACK_ID)) {
        session.trackIds = [DEFAULT_BREAK_TRACK_ID];
      }
      playNext(session);
    };
    player = startTrack(trackId, session.volume, { loop: !session.shuffle, onEnd, onFail });
    if (!player) {
      music = null;
      setNowPlaying(null);
      return false;
    }
    session.player = player;
    setNowPlaying(trackId);
    return true;
  }

  return {
    /** Create or resume the AudioContext; call from a click handler. */
    unlock() {
      context();
      // Some browsers list their voices only after the first ask.
      try {
        speech?.synth.getVoices?.();
      } catch {
        // No voices: the spoken cue falls back to the chime.
      }
    },

    /**
     * @param {'green'|'yellow'|'red'} color
     * @param {number} volume
     * @param {'chime'|'voice'} [style]
     */
    playCue(color, volume, style = 'chime') {
      if (!(color in CUE_PATTERNS) || !(volume > 0)) return false;
      if (style === 'voice' && this.speakCue(color, volume)) return true;
      const ac = context();
      if (!ac) return false;
      const start = ac.currentTime + 0.02;
      CUE_PATTERNS[color].forEach((frequency, i) => {
        const at = start + i * 0.22;
        playTone(ac, ac.destination, { frequency, start: at, duration: 0.9, peak: volume * CUE_LEVEL });
        // A quiet octave above gives it a bell's shimmer rather than a beep.
        playTone(ac, ac.destination, { frequency: frequency * 2, start: at, duration: 0.5, peak: volume * CUE_LEVEL * 0.2 });
      });
      return true;
    },

    /** Whether this device has speech synthesis; without it the voice cue chimes. */
    canSpeak() {
      return Boolean(speech);
    },

    /**
     * Say the colour ("Yellow … yellow"), one word at a time with
     * SPOKEN_CUE_GAP_MS between them. False when this device cannot speak.
     */
    speakCue(color, volume) {
      const text = SPOKEN_CUES[color];
      if (!speech || !text || !(volume > 0)) return false;
      const { synth, Utterance } = speech;
      const run = { stopped: false, gap: null, watchdog: null, utterance: null };
      const say = (words, i, voice) => {
        if (run.stopped) return;
        const utterance = new Utterance(words[i]);
        utterance.lang = 'en-US';
        if (voice) utterance.voice = voice;
        utterance.volume = volume;
        // Held until said: a browser may drop an utterance nothing points at,
        // and its `end` with it.
        run.utterance = utterance;
        if (i < words.length - 1) {
          let moved = false;
          const next = () => {
            if (moved || run.stopped) return;
            moved = true;
            clearTimeout(run.watchdog);
            run.gap = setTimeout(() => {
              try {
                say(words, i + 1, voice);
              } catch {
                if (spoken === run) stopSpokenCue();
              }
            }, SPOKEN_CUE_GAP_MS);
          };
          utterance.onend = next;
          utterance.onerror = next;
          run.watchdog = setTimeout(next, SPOKEN_WORD_TIMEOUT_MS);
        }
        synth.speak(utterance);
      };
      try {
        // A cue that jumps ahead replaces one still being said, and the words
        // it had still to say.
        stopSpokenCue();
        if (synth.speaking || synth.pending) synth.cancel();
        spoken = run;
        say(cueWords(text), 0, pickCueVoice(synth.getVoices?.()));
        return true;
      } catch {
        if (spoken === run) stopSpokenCue();
        return false;
      }
    },

    /**
     * Start break music: a track id, or a playlist from breakPlaylist(). Asking
     * for what is already playing leaves it playing.
     *
     * @param {string|{key: string, trackIds: string[], shuffle: boolean}} selection
     */
    startMusic(selection, volume) {
      const playlist = typeof selection === 'string' ? { key: selection, trackIds: [selection], shuffle: false } : selection;
      if (music?.key === playlist.key) return true;
      this.stopMusic();
      const trackIds = playlist.trackIds.length ? [...playlist.trackIds] : [DEFAULT_BREAK_TRACK_ID];
      music = {
        key: playlist.key,
        trackIds,
        shuffle: Boolean(playlist.shuffle) && trackIds.length > 1,
        queue: [],
        failed: new Set(),
        lastId: null,
        player: null,
        volume,
      };
      return playNext(music);
    },

    /** In shuffle, move on to the next track now. */
    skipTrack() {
      if (music?.shuffle) playNext(music);
    },

    stopMusic() {
      music?.player?.stop();
      music = null;
      setNowPlaying(null);
    },

    setMusicVolume(volume) {
      if (!music) return;
      music.volume = volume;
      music.player?.setVolume(volume);
    },

    isMusicPlaying() {
      return music !== null;
    },

    /** {trackId} of the track playing now, or null; the same object until it changes. */
    getNowPlaying() {
      return nowPlaying;
    },

    /** @returns {() => void} unsubscribe */
    subscribeMusic(listener) {
      musicListeners.add(listener);
      return () => musicListeners.delete(listener);
    },
  };
}
