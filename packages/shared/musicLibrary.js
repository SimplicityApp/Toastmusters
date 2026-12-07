/**
 * The user's own break music (Pro): audio files they add, kept on this
 * computer only.
 *
 * The files go into IndexedDB, in a database of their own so the card images'
 * start-up read never loads megabytes of music. Their names and ids go into
 * the sound settings (`myTracks`), which are per-device too, so the track list
 * is there synchronously for the settings and the player. Nothing is uploaded
 * anywhere: the music never leaves the computer it was added on, and the app
 * never hosts anyone's music.
 */

import { MAX_MY_TRACKS, MY_TRACK_PREFIX, getSoundSettings, updateSoundSettings } from './timerSounds.js';

const DB_NAME = 'toastmaster-music';
const DB_VERSION = 1;
const STORE = 'tracks';

export const MY_TRACK_MAX_BYTES = 20 * 1024 * 1024;

// Some systems give an audio file no MIME type; its extension says enough.
const AUDIO_EXTENSION = /\.(mp3|m4a|aac|wav|wave|ogg|oga|opus|flac|webm|aif|aiff|caf)$/i;

/** What each refusal says to the user. */
export const MY_TRACK_ERRORS = Object.freeze({
  'not-audio': "That file isn't music. Pick an audio file, such as an MP3 or M4A.",
  'too-big': 'That file is over 20 MB. Pick a smaller one.',
  'too-many': `You can keep up to ${MAX_MY_TRACKS} tracks. Remove one to add another.`,
  unplayable: "That file can't be played here. Try an MP3 or M4A.",
  storage: "Couldn't save it on this computer. Its storage may be full or blocked.",
});

export class MyTrackError extends Error {
  /** @param {keyof MY_TRACK_ERRORS} code */
  constructor(code) {
    super(MY_TRACK_ERRORS[code]);
    this.name = 'MyTrackError';
    this.code = code;
  }
}

let dbPromise = null;

/** Open (and create) the music database; null when IndexedDB is missing or refuses. */
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

/** One request in its own transaction, as a promise of its result. */
function run(db, mode, makeRequest) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = makeRequest(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error);
  });
}

function newTrackId() {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${MY_TRACK_PREFIX}${random}`;
}

/** "02 - Morning_Walk.mp3" → "02 - Morning_Walk". */
export function trackNameFromFile(fileName) {
  const name = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  return (name || 'My track').slice(0, 80);
}

export function isAudioFile(file) {
  return Boolean(file) && ((file.type || '').startsWith('audio/') || AUDIO_EXTENSION.test(file.name || ''));
}

/**
 * Resolve once the browser has read the file's header, reject when it says it
 * cannot play it. A browser that reads nothing in time gets the benefit of the
 * doubt: the player falls back to the built-in music if it really cannot play.
 */
export function probeAudioFile(file, { createAudio = () => new Audio(), timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = URL.createObjectURL(file);
    } catch {
      resolve();
      return;
    }
    const audio = createAudio();
    const done = (ok) => {
      clearTimeout(timer);
      audio.removeAttribute?.('src');
      URL.revokeObjectURL(url);
      if (ok) resolve();
      else reject(new MyTrackError('unplayable'));
    };
    const timer = setTimeout(() => done(true), timeoutMs);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => done(true), { once: true });
    audio.addEventListener('error', () => done(false), { once: true });
    audio.src = url;
  });
}

/**
 * Keep an audio file for break music and list it in the settings.
 *
 * @param {File} file
 * @param {{probe?: (file: File) => Promise<void>}} [options]
 * @returns {Promise<{id: string, name: string}>}
 * @throws {MyTrackError}
 */
export async function addMyTrack(file, { probe = probeAudioFile } = {}) {
  if (getSoundSettings().myTracks.length >= MAX_MY_TRACKS) throw new MyTrackError('too-many');
  if (!isAudioFile(file)) throw new MyTrackError('not-audio');
  if (file.size > MY_TRACK_MAX_BYTES) throw new MyTrackError('too-big');
  await probe(file);

  const db = await openDb();
  if (!db) throw new MyTrackError('storage');
  const id = newTrackId();
  try {
    // The bytes, not the File or a Blob: some engines keep a File as a
    // reference to the disk, which goes stale when the user moves the
    // original, and WebKit refuses Blobs in IndexedDB outright when its
    // storage is not persistent.
    const record = { type: file.type || 'audio/mpeg', data: await file.arrayBuffer() };
    await run(db, 'readwrite', (store) => store.put(record, id));
  } catch {
    throw new MyTrackError('storage');
  }
  const track = { id, name: trackNameFromFile(file.name) };
  // Read the list again: another add may have finished while this one saved.
  updateSoundSettings({ myTracks: [...getSoundSettings().myTracks, track] });
  return track;
}

/** Forget a track: off the list first (so nothing picks it), then the file. */
export async function removeMyTrack(id) {
  updateSoundSettings({ myTracks: getSoundSettings().myTracks.filter((t) => t.id !== id) });
  const db = await openDb();
  if (!db) return;
  try {
    await run(db, 'readwrite', (store) => store.delete(id));
  } catch {
    // Left behind: pruneMyTracks clears it next time.
  }
}

/** The file for a track, as a Blob, or null when it is gone. */
export async function loadMyTrack(id) {
  const db = await openDb();
  if (!db) return null;
  try {
    const record = await run(db, 'readonly', (store) => store.get(id));
    if (!record?.data) return null;
    return new Blob([record.data], { type: record.type });
  } catch {
    return null;
  }
}

/** Delete files no listed track points at (a removal that failed halfway, cleared settings). */
export async function pruneMyTracks() {
  const db = await openDb();
  if (!db) return;
  try {
    const listed = new Set(getSoundSettings().myTracks.map((t) => t.id));
    const keys = await run(db, 'readonly', (store) => store.getAllKeys());
    const orphans = keys.filter((key) => !listed.has(key));
    if (orphans.length) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        for (const key of orphans) tx.objectStore(STORE).delete(key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
  } catch {
    // Not worth bothering anyone about.
  }
}

/** Test seam: forget the open database. */
export function resetMusicLibraryForTests() {
  dbPromise?.then((db) => db?.close());
  dbPromise = null;
}
