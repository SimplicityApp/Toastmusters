import { describe, it, expect, vi } from 'vitest';
import { parseRange, withByteRange, withoutRange, READ_SIZE } from './byte-range.js';

// A file bigger than two reads, so a range can start and end mid-read.
const SIZE = READ_SIZE * 2 + 12_345;
const FILE = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7) % 251);
const ETAG = '"abc123"';

/**
 * The asset store's answer for a video: the whole file, 200, as a byte stream
 * that arrives in odd-sized chunks (a range boundary never lines up with one).
 */
function videoAnswer({ type = 'video/mp4', bytes = FILE, chunk = 10_007, headers = {}, withLength = true } = {}) {
  let offset = 0;
  const body = new ReadableStream({
    type: 'bytes',
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        // A byte stream has to finish a pending BYOB read itself.
        controller.byobRequest?.respond(0);
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': type,
      ...(withLength ? { 'content-length': String(bytes.length) } : {}),
      etag: ETAG,
      'cache-control': 'public, max-age=0, must-revalidate',
      ...headers,
    },
  });
}

const get = (headers = {}, method = 'GET') => new Request('https://www.toastmusters.com/video/x.mp4', { method, headers });
const bytesOf = async (res) => Buffer.from(await res.arrayBuffer());
// Buffer.equals, not toEqual: a deep compare of half a megabyte takes most of a second.
const expectBytes = (actual, expected) => {
  expect(actual.length).toBe(expected.length);
  expect(actual.equals(Buffer.from(expected))).toBe(true);
};

describe('parseRange', () => {
  it.each([
    ['bytes=0-1', { start: 0, end: 1 }],
    ['bytes=0-', { start: 0, end: 999 }],
    ['bytes=500-', { start: 500, end: 999 }],
    ['bytes=10-20', { start: 10, end: 20 }],
    ['bytes=990-5000', { start: 990, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=-5000', { start: 0, end: 999 }],
    ['BYTES=1-2', { start: 1, end: 2 }],
  ])('%s of a 1000-byte file', (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });

  it.each(['bytes=1000-', 'bytes=1000-1001', 'bytes=-0'])('%s of a 1000-byte file is unsatisfiable', (header) => {
    expect(parseRange(header, 1000)).toBe('unsatisfiable');
  });

  it.each(['bytes=0-1,5-6', 'items=0-1', 'bytes=-', 'bytes=5-1', 'bytes=a-b', 'bytes 0-1', ''])(
    '%j is ignored',
    (header) => {
      expect(parseRange(header, 1000)).toBeNull();
    }
  );
});

describe('withoutRange', () => {
  it('drops Range and If-Range and keeps everything else', () => {
    const request = get({ range: 'bytes=0-1', 'if-range': ETAG, 'if-none-match': ETAG, host: 'www.toastmusters.com' });
    const stripped = withoutRange(request);
    expect(stripped.headers.has('range')).toBe(false);
    expect(stripped.headers.has('if-range')).toBe(false);
    expect(stripped.headers.get('if-none-match')).toBe(ETAG);
    expect(stripped.url).toBe(request.url);
  });

  it('hands back a request without a Range as it is', () => {
    const request = get();
    expect(withoutRange(request)).toBe(request);
  });
});

describe('withByteRange on a video', () => {
  it('answers "bytes=0-1" (WebKit\'s first request) with a 206 of two bytes', async () => {
    const res = await withByteRange(get({ range: 'bytes=0-1' }), videoAnswer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-1/${SIZE}`);
    expect(res.headers.get('content-length')).toBe('2');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expectBytes(await bytesOf(res), FILE.slice(0, 2));
  });

  it('answers "bytes=0-" (Chromium\'s first request) with a 206 of the whole file', async () => {
    const res = await withByteRange(get({ range: 'bytes=0-' }), videoAnswer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-${SIZE - 1}/${SIZE}`);
    expect(res.headers.get('content-length')).toBe(String(SIZE));
    expectBytes(await bytesOf(res), FILE);
  });

  it('answers a seek past the first read ("bytes=N-") with the rest of the file', async () => {
    const start = READ_SIZE + 4_321;
    const res = await withByteRange(get({ range: `bytes=${start}-` }), videoAnswer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes ${start}-${SIZE - 1}/${SIZE}`);
    expect(res.headers.get('content-length')).toBe(String(SIZE - start));
    expectBytes(await bytesOf(res), FILE.slice(start));
  });

  it('answers a closed range that spans reads with exactly its bytes', async () => {
    const start = 1_000;
    const end = READ_SIZE * 2 + 5;
    const res = await withByteRange(get({ range: `bytes=${start}-${end}` }), videoAnswer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${SIZE}`);
    expectBytes(await bytesOf(res), FILE.slice(start, end + 1));
  });

  it('answers a suffix range with the end of the file', async () => {
    const res = await withByteRange(get({ range: 'bytes=-500' }), videoAnswer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes ${SIZE - 500}-${SIZE - 1}/${SIZE}`);
    expectBytes(await bytesOf(res), FILE.slice(SIZE - 500));
  });

  it('answers a range past the end with a 416 that names the size', async () => {
    const res = await withByteRange(get({ range: `bytes=${SIZE}-` }), videoAnswer());
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe(`bytes */${SIZE}`);
    expect(await res.text()).toBe('');
  });

  it('keeps the asset store\'s headers on a range', async () => {
    const res = await withByteRange(get({ range: 'bytes=0-1' }), videoAnswer());
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('etag')).toBe(ETAG);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
  });

  it('sends the whole file, offering ranges, to a request without one', async () => {
    const res = await withByteRange(get(), videoAnswer());
    expect(res.status).toBe(200);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.has('content-range')).toBe(false);
    expectBytes(await bytesOf(res), FILE);
  });

  it.each([
    ['several ranges', { range: 'bytes=0-1,4-5' }],
    ['another unit', { range: 'items=0-1' }],
    ['an If-Range for another version', { range: 'bytes=0-1', 'if-range': '"old"' }],
    ['an If-Range date', { range: 'bytes=0-1', 'if-range': 'Wed, 10 Dec 2026 00:00:00 GMT' }],
  ])('sends the whole file for %s', async (_, headers) => {
    const res = await withByteRange(get(headers), videoAnswer());
    expect(res.status).toBe(200);
    expectBytes(await bytesOf(res), FILE);
  });

  it('honours an If-Range that matches the ETag', async () => {
    const res = await withByteRange(get({ range: 'bytes=0-1', 'if-range': ETAG }), videoAnswer());
    expect(res.status).toBe(206);
  });

  it('sends the whole file when the ETag is weak, whatever If-Range says', async () => {
    const res = await withByteRange(
      get({ range: 'bytes=0-1', 'if-range': 'W/"abc123"' }),
      videoAnswer({ headers: { etag: 'W/"abc123"' } })
    );
    expect(res.status).toBe(200);
  });
});

describe('withByteRange leaves alone', () => {
  it('anything that is not a video', async () => {
    const answer = new Response('<p>hi</p>', { headers: { 'content-type': 'text/html', 'content-length': '9' } });
    expect(await withByteRange(get({ range: 'bytes=0-1' }), answer)).toBe(answer);
  });

  it.each([304, 404])('a %i', async (status) => {
    const answer = new Response(null, { status, headers: { 'content-type': 'video/mp4' } });
    expect(await withByteRange(get({ range: 'bytes=0-1' }), answer)).toBe(answer);
  });

  it('a HEAD', async () => {
    const answer = videoAnswer();
    expect(await withByteRange(get({ range: 'bytes=0-1' }, 'HEAD'), answer)).toBe(answer);
  });

  it('a video with neither a Content-Length nor an ETag', async () => {
    const answer = new Response(new Uint8Array(10), { headers: { 'content-type': 'video/mp4' } });
    expect(await withByteRange(get({ range: 'bytes=0-1' }), answer)).toBe(answer);
  });

  it('a video whose body is not a byte stream', async () => {
    const body = new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array(10)); c.close(); } });
    const answer = new Response(body, { headers: { 'content-type': 'video/mp4', 'content-length': '10' } });
    expect(await withByteRange(get({ range: 'bytes=0-1' }), answer)).toBe(answer);
  });
});

// As workerd hands the asset store's answer to the Worker: the length is on
// the wire, not in the headers. Each test has its own ETag, since sizes are
// kept per isolate.
describe('withByteRange without a Content-Length', () => {
  let tag = 0;
  const unmeasured = () => {
    const etag = `"measure-${(tag += 1)}"`;
    const answer = () => videoAnswer({ withLength: false, headers: { etag } });
    return { etag, answer, refetch: vi.fn(async () => answer()) };
  };

  it('counts the file once, then answers ranges from the asset store\'s next answer', async () => {
    const { answer, refetch } = unmeasured();
    const start = READ_SIZE + 99;

    const first = await withByteRange(get({ range: `bytes=${start}-` }), answer(), refetch);
    expect(first.status).toBe(206);
    expect(first.headers.get('content-range')).toBe(`bytes ${start}-${SIZE - 1}/${SIZE}`);
    expectBytes(await bytesOf(first), FILE.slice(start));
    expect(refetch).toHaveBeenCalledTimes(1);

    const second = await withByteRange(get({ range: 'bytes=0-' }), answer(), refetch);
    expect(second.status).toBe(206);
    expect(second.headers.get('content-length')).toBe(String(SIZE));
    expectBytes(await bytesOf(second), FILE);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('answers a range past the end, once counted, with a 416', async () => {
    const { answer, refetch } = unmeasured();
    const res = await withByteRange(get({ range: `bytes=${SIZE + 5}-` }), answer(), refetch);
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe(`bytes */${SIZE}`);
  });

  it('offers ranges on the whole file without counting it', async () => {
    const { answer, refetch } = unmeasured();
    const res = await withByteRange(get(), answer(), refetch);
    expect(res.status).toBe(200);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(refetch).not.toHaveBeenCalled();
  });

  it('sends the asset store\'s next answer whole when a deploy changed the video in between', async () => {
    const { answer } = unmeasured();
    const changed = videoAnswer({ withLength: false, headers: { etag: '"after-deploy"' } });
    const res = await withByteRange(get({ range: 'bytes=0-1' }), answer(), async () => changed);
    expect(res).toBe(changed);
  });
});

describe('withByteRange when the asset store sends less than it promised', () => {
  it('fails the range rather than send the wrong bytes', async () => {
    const short = FILE.slice(0, 100);
    const answer = videoAnswer({ bytes: short, headers: { 'content-length': String(SIZE) } });
    await expect(withByteRange(get({ range: `bytes=${SIZE - 10}-` }), answer)).rejects.toThrow(/before the range/);
  });
});
