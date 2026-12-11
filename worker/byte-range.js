/**
 * Byte ranges for the site's videos.
 *
 * The asset store ignores Range: it answers every request for a file with a
 * 200 and the whole body (prod, 2026-12-10, `Range: bytes=0-1` on
 * /video/hero-loop.mp4 came back 200 with all 186,882 bytes). WebKit plays and
 * seeks such a video anyway. Chromium (Chrome, Edge, Zoom on Windows) plays it
 * but reports `seekable` as [0, 0], so every seek jumps back to the start: a
 * tutorial's scrubber was useless there. So the Worker answers Range itself
 * for video files: a 206 with the requested bytes, a 416 for a range past the
 * end, and `Accept-Ranges: bytes` on the whole file.
 *
 * Videos only. Everything else keeps the asset store's answer, Range or not.
 * A server may ignore Range (RFC 9110 §14.2), and so this does for anything it
 * does not understand: several ranges, another unit, an If-Range that no longer
 * matches. The browser then gets the whole file, as before.
 *
 * The asset store's answer carries no Content-Length header in workerd (the
 * length goes on the wire from the KV stream, out of the Worker's sight), and a
 * range needs the file's size. So the first range asked of a video in an
 * isolate counts its bytes, and asks the asset store for it again to send the
 * range. The size is kept by ETag, which is the asset's content hash: a deploy
 * that changes the video changes the tag.
 */

// One read's size, skipping to the range or sending it. Big reads keep a seek
// near the end of a long video to a few dozen reads, not one per network chunk.
export const READ_SIZE = 256 * 1024;

const UNSATISFIABLE = 'unsatisfiable';

// File sizes this isolate has counted, by ETag. A handful of videos; the cap
// only guards against a store that hands out a new tag on every answer.
const sizesByEtag = new Map();
const MAX_SIZES = 64;

/**
 * Parse a Range header against a file of `size` bytes.
 *
 * @param {string} header - e.g. "bytes=0-1", "bytes=500-", "bytes=-500"
 * @param {number} size - the file's length in bytes
 * @returns {{start: number, end: number} | 'unsatisfiable' | null} the
 *   inclusive byte span; 'unsatisfiable' for a range past the end; null when
 *   the header should be ignored (malformed, several ranges, another unit)
 */
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  if (first === '' && last === '') return null;

  // "bytes=-500": the last 500 bytes, or the whole file if it is shorter.
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0) return UNSATISFIABLE;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(first);
  const end = last === '' ? Infinity : Number(last);
  if (end < start) return null;
  if (start >= size) return UNSATISFIABLE;
  return { start, end: Math.min(end, size - 1) };
}

/**
 * The request the asset store should see: the same, without Range. The store
 * would ignore the range anyway, and it leaves Cache-Control off any answer to
 * a request that carries one (workers-sdk asset-worker, `isCacheable`).
 *
 * @param {Request} request
 * @returns {Request}
 */
export function withoutRange(request) {
  if (!request.headers.has('range')) return request;
  const headers = new Headers(request.headers);
  headers.delete('range');
  headers.delete('if-range');
  return new Request(request, { headers });
}

/**
 * Answer a request's Range from the asset store's full answer, for videos.
 *
 * @param {Request} request - the browser's request, Range included
 * @param {Response} response - the asset store's answer to it, without Range
 * @param {() => Promise<Response>} refetch - asks the asset store again, for
 *   when this answer's body went to counting the file's size
 * @returns {Promise<Response>} a 206 or 416 for a video range, the full video
 *   with Accept-Ranges otherwise, anything that is not a video untouched
 */
export async function withByteRange(request, response, refetch) {
  if (request.method !== 'GET' || response.status !== 200 || !response.body) return response;
  if (!(response.headers.get('content-type') || '').startsWith('video/')) return response;
  // A body that is not a byte stream cannot be read in big reads. Don't offer
  // ranges then; no asset store answer has been one so far.
  if (!isByteStream(response.body)) return response;
  const etag = response.headers.get('etag');
  const declared = Number(response.headers.get('content-length'));
  const knownSize = Number.isSafeInteger(declared) && declared > 0 ? declared : sizesByEtag.get(etag);
  // Without a length or a tag to keep a counted one by, offer no ranges.
  if (knownSize === undefined && !etag) return response;

  const header = request.headers.get('range');
  const wantsRange = Boolean(header) && ifRangeMatches(request, response) && parseRange(header, Number.MAX_SAFE_INTEGER) !== null;
  if (!wantsRange) return respond(response.body, response.headers, 200, response.statusText, { 'Accept-Ranges': 'bytes' });

  let size = knownSize;
  if (size === undefined) {
    size = await countBytes(response.body);
    if (sizesByEtag.size >= MAX_SIZES) sizesByEtag.clear();
    sizesByEtag.set(etag, size);
    response = await refetch();
    // A deploy between the two answers: send whatever the store has now, whole.
    if (response.status !== 200 || !response.body || response.headers.get('etag') !== etag || !isByteStream(response.body)) {
      return response;
    }
  }

  const range = parseRange(header, size);
  if (range === UNSATISFIABLE) {
    await response.body.cancel();
    return respond(null, response.headers, 416, 'Range Not Satisfiable', {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes */${size}`,
      'Content-Length': null,
      'Content-Type': null,
    });
  }

  const { start, end } = range;
  const length = end - start + 1;
  // Chromium's first request is "bytes=0-": the whole file, passed on as is.
  const body = start === 0 && length === size ? response.body : await sliceBody(response.body, start, length);
  return respond(body, response.headers, 206, 'Partial Content', {
    'Accept-Ranges': 'bytes',
    'Content-Range': `bytes ${start}-${end}/${size}`,
    'Content-Length': String(length),
  });
}

/** A response with the asset store's headers, these changed (null deletes one). */
function respond(body, storeHeaders, status, statusText, changes) {
  const headers = new Headers(storeHeaders);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  return new Response(body, { status, statusText, headers });
}

/**
 * Does If-Range allow a partial answer? Only on a strong ETag match (RFC 9110
 * §13.1.5); a date or a weak tag means "send it all".
 */
function ifRangeMatches(request, response) {
  const ifRange = request.headers.get('if-range');
  if (!ifRange) return true;
  const etag = response.headers.get('etag');
  return Boolean(etag) && !etag.startsWith('W/') && ifRange.trim() === etag;
}

function isByteStream(body) {
  try {
    body.getReader({ mode: 'byob' }).releaseLock();
    return true;
  } catch {
    return false;
  }
}

/**
 * Read into `view` from a BYOB reader. In workerd, readAtLeast fills it (fewer
 * bytes only at the end of the stream), so a long skip is a few big reads
 * however small the network's chunks. Elsewhere (Node, for the tests) a plain
 * read takes what is ready; every caller loops until it has what it needs.
 */
function readInto(reader, view) {
  return typeof reader.readAtLeast === 'function' ? reader.readAtLeast(view.byteLength, view) : reader.read(view);
}

/** Read `body` to its end and say how many bytes it held. */
async function countBytes(body) {
  const reader = body.getReader({ mode: 'byob' });
  let buffer = new ArrayBuffer(READ_SIZE);
  let count = 0;
  for (;;) {
    const { value, done } = await readInto(reader, new Uint8Array(buffer));
    if (value) {
      count += value.byteLength;
      buffer = value.buffer;
    }
    if (done) return count;
  }
}

/**
 * The `length` bytes of `body` that start at `start`.
 *
 * Skips to `start` first, reusing one buffer, then sends the range in reads of
 * READ_SIZE and cancels the rest of the file. With a FixedLengthStream
 * (workerd) the answer carries its Content-Length rather than going chunked.
 */
async function sliceBody(body, start, length) {
  const reader = body.getReader({ mode: 'byob' });

  let scratch = new ArrayBuffer(Math.min(READ_SIZE, Math.max(start, 1)));
  for (let skipped = 0; skipped < start; ) {
    const want = Math.min(scratch.byteLength, start - skipped);
    const { value, done } = await readInto(reader, new Uint8Array(scratch, 0, want));
    if (done || !value?.byteLength) throw new Error(`video ended at byte ${skipped}, before the range at ${start}`);
    skipped += value.byteLength;
    scratch = value.buffer;
  }

  let remaining = length;
  const range = new ReadableStream({
    async pull(controller) {
      const { value, done } = await readInto(reader, new Uint8Array(Math.min(READ_SIZE, remaining)));
      if (done || !value?.byteLength) {
        controller.error(new Error(`video ended ${remaining} bytes before the end of the range`));
        return;
      }
      remaining -= value.byteLength;
      controller.enqueue(value);
      if (remaining === 0) {
        controller.close();
        reader.cancel().catch(() => {});
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  if (typeof FixedLengthStream !== 'function') return range;
  const fixed = new FixedLengthStream(length);
  range.pipeTo(fixed.writable).catch(() => {});
  return fixed.readable;
}
