/**
 * Named groups of people an announcement can be limited to: a text file of
 * Zoom user ids, one per line, on the owner's own computer. The repository is
 * public, so a campaign file holds only the group's name.
 *
 * Reading one throws whenever it is missing, empty or not a list of ids: a
 * campaign meant for a few must never fall back to everyone.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isLinkableUid } from '../../worker/unsubscribe.js';

export const SEGMENT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** ANNOUNCE_SEGMENTS_DIR, else a folder beside this Mac user's other Toastmusters data. */
export function segmentsDir(env = process.env, home = homedir()) {
  return env.ANNOUNCE_SEGMENTS_DIR?.trim() || join(home, 'Library', 'Application Support', 'Toastmusters', 'segments');
}

/**
 * The Zoom user ids in one group. A PostHog export's `zoom:` prefix is dropped.
 *
 * @param {string} name - a campaign's "segment"
 * @returns {Set<string>}
 */
export function readSegment(name, dir = segmentsDir()) {
  if (!SEGMENT_NAME.test(String(name))) throw new Error(`Not a segment name: ${name}`);
  const path = join(dir, `${name}.txt`);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`The segment "${name}" has no list. Put its Zoom user ids, one per line, in ${path}`);
  }
  const uids = text.split(/\r?\n/).map((line) => line.trim().replace(/^zoom:/, '')).filter(Boolean);
  const bad = uids.findIndex((uid) => !isLinkableUid(uid));
  if (bad !== -1) throw new Error(`${path} should hold one Zoom user id per line; entry ${bad + 1} is something else.`);
  if (!uids.length) throw new Error(`${path} is empty.`);
  return new Set(uids);
}
