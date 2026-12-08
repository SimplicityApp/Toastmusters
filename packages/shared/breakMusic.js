/**
 * The built-in break music: short loops written out as notes and played by
 * the synthesizer in timerSounds.js. Nothing to download, nothing to license.
 *
 * A song is one loop of `lengthBeats` beats at `bpm`. Each part has a voice
 * (how its notes sound) and its notes as [pitch, beats]:
 *   - a pitch is a note name ('E5', 'F#4', 'Bb3'), several separated by
 *     spaces for a chord ('A3 C4 E4'), or '-' for a rest;
 *   - every part adds up to exactly `lengthBeats` (the unit test checks).
 * A drum part gives one bar per lane, a character per step: 'x' hits, '.' rests.
 *
 * Voice fields: type (oscillator wave), peak (loudness, before the master
 * volume), gate (share of the note's length it sounds, default 0.9),
 * minSeconds / maxSeconds (clamp that length), attack, sustain + release
 * (hold at peak, then fade, for pads), harmonic ({ratio, level}: a quiet
 * overtone that colours the tone).
 */

const MUSIC_BOX = {
  id: 'music-box',
  label: 'Music box',
  bpm: 112,
  lengthBeats: 32,
  parts: [
    {
      voice: { type: 'triangle', peak: 0.5 },
      notes: [
        ['E5', 0.5], ['G5', 0.5], ['C6', 1], ['B5', 0.5], ['A5', 0.5], ['G5', 1],
        ['A5', 0.5], ['B5', 0.5], ['C6', 0.5], ['A5', 0.5], ['G5', 2],
        ['F5', 0.5], ['A5', 0.5], ['G5', 0.5], ['F5', 0.5], ['E5', 1], ['C5', 1],
        ['D5', 0.5], ['E5', 0.5], ['F5', 0.5], ['D5', 0.5], ['G5', 2],
        ['E5', 0.5], ['G5', 0.5], ['C6', 1], ['B5', 0.5], ['A5', 0.5], ['G5', 1],
        ['A5', 0.5], ['B5', 0.5], ['C6', 0.5], ['D6', 0.5], ['E6', 2],
        ['D6', 0.5], ['C6', 0.5], ['B5', 0.5], ['A5', 0.5], ['G5', 0.5], ['F5', 0.5], ['E5', 0.5], ['D5', 0.5],
        ['C5', 1], ['G5', 1], ['C6', 2],
      ],
    },
    {
      voice: { type: 'sine', peak: 0.35 },
      // Two half-note bass notes per bar.
      notes: ['C3', 'G3', 'F3', 'C3', 'F3', 'C3', 'G3', 'G2', 'C3', 'G3', 'F3', 'A3', 'G3', 'G2', 'C3', 'C3'].map(
        (note) => [note, 2],
      ),
    },
  ],
};

/** [[chord, beats], ...] for each bar's chord, in the given rhythm. */
function comp(chords, rhythm) {
  return chords.flatMap((chord) => rhythm.map(([hit, beats]) => [hit ? chord : '-', beats]));
}

// ii-V-I in F with a walking bass and a vibraphone tune; brushes underneath.
const LOUNGE_CHORDS = {
  Gm7: 'Bb3 D4 F4',
  C7: 'Bb3 E4 G4',
  Fmaj7: 'A3 C4 E4',
  Dm7: 'A3 C4 F4',
};
const LOUNGE_JAZZ = {
  id: 'lounge-jazz',
  label: 'Lounge jazz',
  bpm: 96,
  lengthBeats: 32,
  parts: [
    {
      // Electric piano: on the beat and on the "and" of two.
      voice: { type: 'sine', peak: 0.4, gate: 0.6, harmonic: { ratio: 2, level: 0.25 } },
      notes: comp(
        ['Gm7', 'C7', 'Fmaj7', 'Dm7', 'Gm7', 'C7', 'Fmaj7', 'Fmaj7'].map((name) => LOUNGE_CHORDS[name]),
        [[true, 1.5], [true, 2.5]],
      ),
    },
    {
      voice: { type: 'triangle', peak: 0.4, gate: 0.85 },
      notes: [
        'G2', 'Bb2', 'D3', 'Db3', 'C3', 'Bb2', 'A2', 'G2',
        'F2', 'A2', 'C3', 'C#3', 'D3', 'C3', 'A2', 'Ab2',
        'G2', 'A2', 'Bb2', 'B2', 'C3', 'E3', 'G2', 'E2',
        'F2', 'A2', 'C3', 'A2', 'F2', 'C3', 'A2', 'Ab2',
      ].map((note) => [note, 1]),
    },
    {
      voice: { type: 'sine', peak: 0.42, gate: 0.95, harmonic: { ratio: 2, level: 0.15 } },
      notes: [
        ['-', 1], ['D5', 0.5], ['F5', 0.5], ['A5', 1], ['G5', 1],
        ['E5', 1.5], ['D5', 0.5], ['C5', 1], ['Bb4', 1],
        ['A4', 2], ['C5', 1], ['E5', 1],
        ['D5', 3], ['-', 1],
        ['-', 1], ['Bb4', 0.5], ['D5', 0.5], ['F5', 1], ['A5', 1],
        ['G5', 1.5], ['E5', 0.5], ['Bb4', 1], ['G4', 1],
        ['A4', 1], ['C5', 1], ['E5', 1], ['G5', 1],
        ['F5', 3], ['-', 1],
      ],
    },
    {
      drums: { beatsPerBar: 4, stepsPerBeat: 2, lanes: { kick: 'x...x...', snare: '..x...x.', hat: 'x.x.x.x.' } },
      voice: { levels: { kick: 0.3, snare: 0.1, hat: 0.06 } },
    },
  ],
};

// Four slow seventh chords, a soft tune, and a lazy beat.
const LOFI_CHORDS = ['F3 A3 C4 E4', 'E3 G3 B3 D4', 'D3 F3 A3 C4', 'C3 E3 G3 B3'];
const LOFI_CHILL = {
  id: 'lofi-chill',
  label: 'Lo-fi chill',
  bpm: 80,
  lengthBeats: 32,
  parts: [
    {
      // Held chords fill every moment, so they sit well under the tune.
      voice: { type: 'triangle', peak: 0.15, gate: 0.95, attack: 0.04, sustain: true, release: 0.5 },
      notes: comp([...LOFI_CHORDS, ...LOFI_CHORDS], [[true, 2.5], [true, 1.5]]),
    },
    {
      voice: { type: 'triangle', peak: 0.3, gate: 0.9 },
      notes: [
        ['F2', 4], ['E2', 4], ['D2', 4], ['C2', 2], ['G2', 2],
        ['F2', 4], ['E2', 4], ['D2', 4], ['C2', 2], ['G2', 2],
      ],
    },
    {
      voice: { type: 'sine', peak: 0.4, gate: 0.9 },
      notes: [
        ['-', 1], ['A4', 0.5], ['C5', 0.5], ['E5', 1.5], ['D5', 0.5],
        ['B4', 2], ['G4', 1], ['-', 1],
        ['-', 0.5], ['A4', 0.5], ['C5', 0.5], ['D5', 0.5], ['F5', 1], ['E5', 1],
        ['E5', 1.5], ['D5', 0.5], ['C5', 2],
        ['-', 1], ['C5', 0.5], ['E5', 0.5], ['G5', 1.5], ['A5', 0.5],
        ['G5', 1], ['E5', 1], ['D5', 1], ['B4', 1],
        ['A4', 1], ['C5', 0.5], ['D5', 0.5], ['F5', 1], ['E5', 1],
        ['D5', 0.5], ['C5', 0.5], ['B4', 1], ['G4', 2],
      ],
    },
    {
      drums: { beatsPerBar: 4, stepsPerBeat: 2, lanes: { kick: 'x....x..', snare: '..x...x.', hat: 'xxxxxxxx' } },
      voice: { levels: { kick: 0.45, snare: 0.15, hat: 0.04 } },
    },
  ],
};

// Bright arpeggios over C-Am-F-G, with a shaker on the off-beats.
const MARIMBA_BARS = {
  C: ['C5', 'G5', 'E5', 'G5', 'C6', 'G5', 'E5', 'G5'],
  Am: ['A4', 'E5', 'C5', 'E5', 'A5', 'E5', 'C5', 'E5'],
  F: ['F4', 'C5', 'A4', 'C5', 'F5', 'C5', 'A4', 'C5'],
  G: ['G4', 'D5', 'B4', 'D5', 'G5', 'D5', 'B4', 'D5'],
  Gturn: ['G4', 'B4', 'D5', 'G5', 'F5', 'D5', 'B4', 'G4'],
};
const MARIMBA_BASS = { C: ['C3', 'G2'], Am: ['A2', 'E2'], F: ['F2', 'C3'], G: ['G2', 'D3'] };
const SUNNY_MARIMBA = {
  id: 'sunny-marimba',
  label: 'Sunny marimba',
  bpm: 120,
  lengthBeats: 32,
  parts: [
    {
      voice: { type: 'sine', peak: 0.42, gate: 0.9, maxSeconds: 0.35, harmonic: { ratio: 4, level: 0.12 } },
      notes: ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'Gturn'].flatMap((bar) => MARIMBA_BARS[bar].map((n) => [n, 0.5])),
    },
    {
      voice: { type: 'triangle', peak: 0.38, gate: 0.7 },
      notes: ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G'].flatMap((bar) => {
        const [root, fifth] = MARIMBA_BASS[bar];
        return [[root, 1.5], [root, 0.5], [fifth, 1], [root, 1]];
      }),
    },
    {
      drums: { beatsPerBar: 4, stepsPerBeat: 2, lanes: { kick: 'x...x...', hat: '.x.x.x.x' } },
      voice: { levels: { kick: 0.3, hat: 0.06 } },
    },
  ],
};

// Slow pads that swell and fade, and a few far-off bells.
const CALM_AMBIENT = {
  id: 'calm-ambient',
  label: 'Calm ambient',
  bpm: 66,
  lengthBeats: 32,
  parts: [
    {
      // Pads never stop, so they are kept quiet: the whole song should sit
      // about as loud as the music box.
      voice: { type: 'sine', peak: 0.16, gate: 1, attack: 1.5, sustain: true, release: 2, harmonic: { ratio: 2, level: 0.3 } },
      notes: [['C3 G3 B3 E4', 8], ['A2 E3 G3 C4', 8], ['F2 C3 A3 E4', 8], ['G2 D3 G3 B3', 8]],
    },
    {
      voice: { type: 'sine', peak: 0.3, gate: 1, minSeconds: 2.2, harmonic: { ratio: 3, level: 0.12 } },
      notes: [
        ['E5', 2], ['-', 2], ['G5', 1.5], ['-', 2.5],
        ['C5', 2], ['-', 1], ['D5', 1], ['E5', 3], ['-', 1],
        ['A5', 2], ['-', 2], ['G5', 2], ['E5', 2],
        ['D5', 3], ['-', 1], ['B4', 2], ['G4', 2],
      ],
    },
  ],
};

// I-V-vi-IV in G: off-beat stabs, a bouncing bass and a sing-along hook.
const POP_CHORDS = { G: 'G3 B3 D4', D: 'F#3 A3 D4', Em: 'G3 B3 E4', C: 'G3 C4 E4' };
const POP_BASS = { G: ['G2', 'G3'], D: ['D2', 'D3'], Em: ['E2', 'E3'], C: ['C2', 'C3'] };
const POP_PROGRESSION = ['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C'];
const UPBEAT_POP = {
  id: 'upbeat-pop',
  label: 'Upbeat pop',
  bpm: 124,
  lengthBeats: 32,
  parts: [
    {
      voice: { type: 'square', peak: 0.16, gate: 0.5 },
      notes: comp(POP_PROGRESSION.map((name) => POP_CHORDS[name]), [[false, 0.5], [true, 0.5], [false, 0.5], [true, 0.5], [false, 0.5], [true, 0.5], [false, 0.5], [true, 0.5]]),
    },
    {
      voice: { type: 'triangle', peak: 0.4, gate: 0.7 },
      notes: POP_PROGRESSION.flatMap((name) => {
        const [low, high] = POP_BASS[name];
        return [low, low, high, low, low, low, high, low].map((note) => [note, 0.5]);
      }),
    },
    {
      voice: { type: 'triangle', peak: 0.42, gate: 0.85, harmonic: { ratio: 2, level: 0.2 } },
      notes: [
        ['D5', 0.5], ['D5', 0.5], ['B4', 0.5], ['D5', 0.5], ['E5', 1], ['D5', 1],
        ['A4', 0.5], ['A4', 0.5], ['F#4', 0.5], ['A4', 0.5], ['B4', 1], ['A4', 1],
        ['B4', 0.5], ['B4', 0.5], ['G4', 0.5], ['B4', 0.5], ['D5', 1], ['B4', 0.5], ['A4', 0.5],
        ['G4', 1.5], ['E4', 0.5], ['G4', 1], ['-', 1],
        ['D5', 0.5], ['D5', 0.5], ['B4', 0.5], ['D5', 0.5], ['G5', 1], ['F#5', 1],
        ['E5', 0.5], ['D5', 0.5], ['A4', 0.5], ['D5', 0.5], ['F#5', 1], ['E5', 1],
        ['D5', 0.5], ['B4', 0.5], ['G4', 0.5], ['B4', 0.5], ['E5', 1], ['D5', 1],
        ['C5', 1], ['B4', 0.5], ['A4', 0.5], ['G4', 2],
      ],
    },
    {
      drums: { beatsPerBar: 4, stepsPerBeat: 2, lanes: { kick: 'x.x.x.x.', snare: '..x...x.', hat: '.x.x.x.x' } },
      voice: { levels: { kick: 0.5, snare: 0.18, hat: 0.07 } },
    },
  ],
};

// A waltz in G: oom-pah-pah and a flute tune, three beats to the bar.
const WALTZ_CHORDS = { G: 'B3 D4 G4', D: 'A3 D4 F#4', D7: 'A3 C4 F#4', G7: 'B3 D4 F4', C: 'C4 E4 G4' };
const WALTZ_BARS = ['G', 'G', 'D', 'D7', 'D', 'D7', 'G', 'G', 'G', 'G7', 'C', 'C', 'G', 'D7', 'G', 'G'];
const WALTZ_BASS = ['G2', 'D3', 'D3', 'A2', 'D3', 'A2', 'G2', 'D3', 'G2', 'B2', 'C3', 'G2', 'D3', 'A2', 'G2', 'D3'];
const GARDEN_WALTZ = {
  id: 'garden-waltz',
  label: 'Garden waltz',
  bpm: 144,
  lengthBeats: 48,
  parts: [
    {
      voice: { type: 'triangle', peak: 0.42, gate: 0.9 },
      notes: WALTZ_BASS.flatMap((note) => [[note, 1], ['-', 2]]),
    },
    {
      voice: { type: 'sine', peak: 0.3, gate: 0.6, harmonic: { ratio: 2, level: 0.2 } },
      notes: comp(WALTZ_BARS.map((name) => WALTZ_CHORDS[name]), [[false, 1], [true, 1], [true, 1]]),
    },
    {
      voice: { type: 'sine', peak: 0.42, gate: 0.92, harmonic: { ratio: 2, level: 0.1 } },
      notes: [
        ['B4', 2], ['D5', 1], ['G5', 2], ['D5', 1], ['F#5', 2], ['E5', 1], ['D5', 2], ['C5', 1],
        ['A4', 2], ['D5', 1], ['F#5', 2], ['A5', 1], ['G5', 2], ['B4', 1], ['G4', 3],
        ['B4', 2], ['D5', 1], ['F5', 2], ['D5', 1], ['E5', 2], ['G5', 1], ['E5', 3],
        ['D5', 2], ['B4', 1], ['C5', 2], ['A4', 1], ['B4', 2], ['A4', 1], ['G4', 3],
      ],
    },
  ],
};

/** Every built-in song, in the order the Sounds settings list them. */
export const BREAK_SONGS = Object.freeze([
  MUSIC_BOX,
  LOUNGE_JAZZ,
  LOFI_CHILL,
  SUNNY_MARIMBA,
  CALM_AMBIENT,
  UPBEAT_POP,
  GARDEN_WALTZ,
]);
