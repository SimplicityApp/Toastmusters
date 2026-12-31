import { loadSpeakersTimed, saveSpeakersTimed } from './storage.js';
import { BREAK_ROLE } from './timingRules.js';

/** Two spellings of one name: case, spacing and how an accent was typed do not make a new speaker. */
const nameKey = (name) => String(name ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** The calendar day on this device. */
const dayKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');

/**
 * How many speakers the timer has served in this meeting, for the START that is
 * being reported. The names are compared here, on the device, and only the
 * number is returned: `timer_started` must never carry a name (#245).
 *
 * The highest `speakers_timed` of a meeting is the speakers we know about. A
 * speech started without a name may be a new speaker or one already counted, so
 * it is reported as `speaker_named: false` and leaves the number alone.
 *
 * @param {Object} start
 * @param {string} [start.name] - who is being timed; empty when nobody was named
 * @param {string} start.role - a break has no speaker, so it reports nothing
 * @param {string|null} [start.meetingId] - Zoom's id of this meeting; without
 *   one (the website, a guest) the count is for the day instead
 * @param {Date} [start.now]
 * @returns {{speaker_named: boolean, speakers_timed: number}|{}} event properties
 */
export function countSpeakerTimed({ name, role, meetingId = null, now = new Date() }) {
  if (role === BREAK_ROLE) return {};

  const scope = meetingId ? `meeting:${meetingId}` : `day:${dayKey(now)}`;
  const stored = loadSpeakersTimed();
  const names = stored?.scope === scope ? stored.names : [];
  const key = nameKey(name);
  if (!key) return { speaker_named: false, speakers_timed: names.length };

  if (!names.includes(key)) {
    names.push(key);
    // Replaces the last meeting's record, so its names do not outlive it.
    saveSpeakersTimed({ scope, names });
  }
  return { speaker_named: true, speakers_timed: names.length };
}
