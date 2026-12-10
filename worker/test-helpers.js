import crypto from 'node:crypto';

/**
 * Test-only helpers. Not matched by vitest's `**\/*.test.js` include, and never
 * imported by worker/index.js, so none of this reaches the deployed bundle.
 */

/**
 * Encrypt a payload exactly the way Zoom encrypts an app context, so tests
 * exercise the real envelope rather than a shape invented to match our parser.
 *
 *   [ivLength: 1][iv][aadLength: 2][aad][cipherTextLength: 4][cipherText][tag: 16]
 *
 * base64, AES-256-GCM, key = SHA-256 of the client secret, lengths little-endian.
 *
 * @param {Object} payload - the context JSON (uid, mid, typ, ts, exp)
 * @param {Object} [options]
 * @param {string} options.secret - client secret to derive the key from
 * @param {Buffer} [options.aad] - additional authenticated data
 * @returns {string} base64 context string
 */
export function encryptZoomContext(payload, { secret, aad = Buffer.from('zoom-app') } = {}) {
  const key = crypto.createHash('sha256').update(secret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const cipherText = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const ivLength = Buffer.alloc(1);
  ivLength.writeUInt8(iv.length);
  const aadLength = Buffer.alloc(2);
  aadLength.writeUInt16LE(aad.length);
  const cipherTextLength = Buffer.alloc(4);
  cipherTextLength.writeInt32LE(cipherText.length);

  return Buffer.concat([
    ivLength,
    iv,
    aadLength,
    aad,
    cipherTextLength,
    cipherText,
    tag,
  ]).toString('base64');
}

/**
 * An ASSETS binding stub that answers like the asset store with html_handling
 * "auto-trailing-slash" (wrangler.jsonc). The paths given are the files. A
 * clean URL resolves to its .html file ("/" and "/zoom/" to their index.html,
 * "/404" to 404.html), and a request for the .html name itself is a 307 to the
 * clean URL, as production answers it. That redirect is an extra asset request,
 * which Cloudflare counts as a cache miss, so a Worker fetch of a .html name
 * shows up as a 307 instead of the page. Anything else is a 404. The resolved
 * file comes back in an `x-asset-path` header, so tests can assert which file
 * the Worker decided to serve.
 *
 * @param {Function} fn - a mock factory such as vitest's `vi.fn`
 * @param {string[]} presentPaths - the files in the asset store
 * @param {Object} [headers] - extra headers on every 200/404 answer
 */
export function assetsStub(fn, presentPaths = [], headers = {}) {
  const present = new Set(presentPaths);
  const resolve = (pathname) => {
    if (pathname.endsWith('/index.html') && present.has(pathname)) {
      return { redirect: pathname.slice(0, -'index.html'.length) };
    }
    if (pathname.endsWith('.html') && present.has(pathname)) {
      return { redirect: pathname.slice(0, -'.html'.length) };
    }
    if (present.has(pathname)) return { file: pathname };
    if (pathname.endsWith('/') && present.has(`${pathname}index.html`)) return { file: `${pathname}index.html` };
    if (!pathname.endsWith('/') && present.has(`${pathname}.html`)) return { file: `${pathname}.html` };
    return {};
  };
  return {
    fetch: fn((request) => {
      const { pathname } = new URL(request.url);
      const { file, redirect } = resolve(pathname);
      if (redirect) {
        return Promise.resolve(new Response(null, { status: 307, headers: { Location: redirect } }));
      }
      return Promise.resolve(
        new Response(file ? `content of ${file}` : 'not found', {
          status: file ? 200 : 404,
          headers: { ...headers, 'x-asset-path': file ?? pathname },
        })
      );
    }),
  };
}
