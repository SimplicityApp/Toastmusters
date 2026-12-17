/**
 * Exceptions, with personal data taken out, before posthog-js sends them.
 *
 * Both apps turn on posthog-js exception autocapture (uncaught errors and
 * unhandled promise rejections, never console errors) and pass this as
 * `before_send`. An error message can carry whatever the code was holding:
 * `JSON.parse` quotes the text it choked on, which can be an agenda full of
 * speakers' names; a failed fetch names its URL, query string and all (a club
 * magic link's token, a checkout session id). So an `$exception` loses:
 *
 * - email addresses, anywhere in a message;
 * - double-quoted and backtick-quoted text in a message, and single-quoted
 *   text with a space in it or longer than a property name (`reading 'foo'`
 *   stays, which is most of what makes a TypeError useful);
 * - the query string and fragment of every URL: in a message, in a stack
 *   frame, and the page's own `$current_url` and `$referrer`.
 *
 * Every other event passes through untouched. If scrubbing itself fails the
 * exception is dropped rather than sent as it was.
 */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const URL_TAIL = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'`<>]+)[?#][^\s"'`<>)]*/gi;
const DOUBLE_QUOTED = /"(?:[^"\\]|\\.)*"/g;
const BACKTICK_QUOTED = /`[^`]*`/g;
const SINGLE_QUOTED = /'((?:[^'\\]|\\.)*)'/g;

// Longer than any property or variable name worth keeping.
const MAX_KEPT_SINGLE_QUOTED = 40;

export const REDACTED = '[redacted]';

/** A URL without its query string or fragment; anything else as it was. */
export function stripUrlQuery(value) {
  if (typeof value !== 'string') return value;
  const cut = value.search(/[?#]/);
  return cut === -1 ? value : value.slice(0, cut);
}

/** An exception message with the personal data in it replaced. */
export function scrubExceptionMessage(message) {
  if (typeof message !== 'string') return message;
  return message
    .replace(URL_TAIL, '$1')
    .replace(EMAIL, '[email]')
    .replace(DOUBLE_QUOTED, `"${REDACTED}"`)
    .replace(BACKTICK_QUOTED, `\`${REDACTED}\``)
    .replace(SINGLE_QUOTED, (whole, inner) =>
      /\s/.test(inner) || inner.length > MAX_KEPT_SINGLE_QUOTED ? `'${REDACTED}'` : whole
    );
}

function scrubFrame(frame) {
  if (!frame || typeof frame !== 'object') return frame;
  const out = { ...frame };
  for (const key of ['filename', 'abs_path', 'url']) {
    if (typeof out[key] === 'string') out[key] = stripUrlQuery(out[key]);
  }
  return out;
}

function scrubException(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const out = { ...entry, value: scrubExceptionMessage(entry.value) };
  const frames = entry.stacktrace?.frames;
  if (Array.isArray(frames)) out.stacktrace = { ...entry.stacktrace, frames: frames.map(scrubFrame) };
  return out;
}

const URL_PROPERTIES = ['$current_url', '$referrer', '$exception_source'];
const MESSAGE_PROPERTIES = ['$exception_message'];

/**
 * posthog-js `before_send`: scrub an `$exception`, pass anything else through.
 *
 * @param {{event: string, properties?: Object}|null} captured
 * @returns {Object|null} the event to send, or null to drop it
 */
export function scrubExceptionEvent(captured) {
  if (!captured || captured.event !== '$exception') return captured;
  try {
    const properties = { ...(captured.properties ?? {}) };
    if (Array.isArray(properties.$exception_list)) {
      properties.$exception_list = properties.$exception_list.map(scrubException);
    }
    for (const key of MESSAGE_PROPERTIES) {
      if (key in properties) properties[key] = scrubExceptionMessage(properties[key]);
    }
    for (const key of URL_PROPERTIES) {
      if (key in properties) properties[key] = stripUrlQuery(properties[key]);
    }
    return { ...captured, properties };
  } catch {
    return null;
  }
}

/**
 * posthog-js `capture_exceptions`: uncaught errors and unhandled rejections.
 * Console errors stay off: they are whatever any library chose to log.
 */
export const EXCEPTION_AUTOCAPTURE = Object.freeze({
  capture_unhandled_errors: true,
  capture_unhandled_rejections: true,
  capture_console_errors: false,
});
