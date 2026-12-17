import { describe, it, expect } from 'vitest';
import {
  EXCEPTION_AUTOCAPTURE,
  REDACTED,
  scrubExceptionEvent,
  scrubExceptionMessage,
  stripUrlQuery,
} from '../exceptionScrub.js';

const exception = (value, extra = {}) => ({
  event: '$exception',
  properties: {
    $exception_list: [
      {
        type: 'SyntaxError',
        value,
        mechanism: { handled: false, type: 'onerror' },
        stacktrace: {
          type: 'raw',
          frames: [
            { filename: 'https://zoom.timer.simple-tech.app/zoom/assets/index-abc.js?v=2', function: 'parse', lineno: 1, colno: 99 },
          ],
        },
      },
    ],
    $current_url: 'https://www.timer.simple-tech.app/club/magic?token=secret-token#x',
    $referrer: 'https://mail.example/inbox?u=pat@club.example',
    $exception_message: value,
    ...extra,
  },
});

describe('scrubExceptionMessage', () => {
  // JSON.parse quotes what it choked on, which can be an agenda of names.
  it('takes out quoted text a parse error repeats', () => {
    expect(scrubExceptionMessage('Unexpected token \'J\', "Jane Doe, Table Topics" is not valid JSON')).toBe(
      `Unexpected token 'J', "${REDACTED}" is not valid JSON`
    );
    expect(scrubExceptionMessage('Unexpected identifier `Jane`')).toBe(`Unexpected identifier \`${REDACTED}\``);
  });

  it('keeps the property name that makes a TypeError useful', () => {
    expect(scrubExceptionMessage("Cannot read properties of undefined (reading 'speakerName')")).toBe(
      "Cannot read properties of undefined (reading 'speakerName')"
    );
    expect(scrubExceptionMessage("undefined is not an object (evaluating 'club.presets.roles')")).toBe(
      "undefined is not an object (evaluating 'club.presets.roles')"
    );
    expect(scrubExceptionMessage("Invalid role 'Jane Doe'")).toBe(`Invalid role '${REDACTED}'`);
  });

  it('takes out email addresses and the query string of any URL', () => {
    expect(scrubExceptionMessage('No club for pat.treasurer@club.example')).toBe('No club for [email]');
    expect(scrubExceptionMessage('Failed to load https://www.timer.simple-tech.app/club/magic?token=abc123 (404)')).toBe(
      'Failed to load https://www.timer.simple-tech.app/club/magic (404)'
    );
  });

  it('leaves anything that is not a string alone', () => {
    expect(scrubExceptionMessage(undefined)).toBeUndefined();
    expect(stripUrlQuery(null)).toBeNull();
    expect(stripUrlQuery('/billing/success?session_id=cs_1')).toBe('/billing/success');
  });
});

describe('scrubExceptionEvent', () => {
  it('scrubs the message, the stack frames and the page URLs of an $exception', () => {
    const out = scrubExceptionEvent(exception('Bad agenda "Jane Doe" from jane@club.example'));
    const [entry] = out.properties.$exception_list;

    expect(entry.value).toBe(`Bad agenda "${REDACTED}" from [email]`);
    expect(out.properties.$exception_message).toBe(entry.value);
    expect(entry.stacktrace.frames[0].filename).toBe('https://zoom.timer.simple-tech.app/zoom/assets/index-abc.js');
    expect(entry.stacktrace.frames[0]).toMatchObject({ function: 'parse', lineno: 1, colno: 99 });
    expect(entry.type).toBe('SyntaxError');
    expect(out.properties.$current_url).toBe('https://www.timer.simple-tech.app/club/magic');
    expect(out.properties.$referrer).toBe('https://mail.example/inbox');
    expect(JSON.stringify(out)).not.toMatch(/Jane|jane@|secret-token|pat@/);
  });

  it('passes every other event through as it was', () => {
    const pageview = { event: '$pageview', properties: { $current_url: 'https://x.example/?source=email' } };
    expect(scrubExceptionEvent(pageview)).toBe(pageview);
    expect(scrubExceptionEvent(null)).toBeNull();
  });

  it('drops an exception it cannot scrub rather than send it whole', () => {
    const hostile = { event: '$exception', properties: { get $exception_list() { throw new Error('boom'); } } };
    expect(scrubExceptionEvent(hostile)).toBeNull();
  });
});

describe('EXCEPTION_AUTOCAPTURE', () => {
  it('captures uncaught errors and rejections, never console errors', () => {
    expect(EXCEPTION_AUTOCAPTURE).toEqual({
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    });
  });
});
