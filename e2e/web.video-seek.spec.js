import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker/index.js';

/**
 * Seeking a tutorial video in Chromium, against the real Worker.
 *
 * The asset store ignores Range and sends every video whole, with a 200.
 * Chromium (Chrome, Edge, Zoom on Windows) then reports `seekable` as [0, 0]
 * and every seek lands back at the start; WebKit seeks either way. The Worker
 * answers the range itself (worker/byte-range.js).
 *
 * The dev server cannot show this: Vite answers Range on its own. So the Worker
 * runs in-process behind a real HTTP server (real Range requests from the media
 * stack, which page.route would sit in front of), and its ASSETS answers like
 * the asset store: the whole file, 200, whatever the Range.
 */

const PUBLIC_DIR = fileURLToPath(new URL('../apps/web/public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };

const assetStore = {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const file = join(PUBLIC_DIR, normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''));
    if (!existsSync(file) || !statSync(file).isFile()) return new Response('not found', { status: 404 });
    const bytes = await readFile(file);
    return new Response(bytes, {
      status: 200,
      // No Content-Length: in workerd it never reaches the Worker's headers,
      // so the Worker counts the video first, as it does in production.
      headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream', etag: `"${file.length}-${bytes.length}"` },
    });
  },
};

let server;
let base;

test.beforeAll(async () => {
  const env = { ASSETS: assetStore };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
  server = createServer(async (req, res) => {
    const response = await worker.fetch(
      new Request(`https://www.toastmusters.com${req.url}`, { method: req.method, headers: { ...req.headers, host: 'www.toastmusters.com' } }),
      env,
      ctx
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body) return res.end();
    // The media stack drops a request mid-file whenever it seeks.
    const body = Readable.fromWeb(response.body).on('error', () => res.destroy());
    res.on('close', () => body.destroy());
    body.pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('a tutorial video seeks to where it is asked and plays on from there', async ({ page }) => {
  const statuses = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/video/tutorials/first-speech.mp4')) statuses.push(response.status());
  });

  await page.goto(`${base}/tutorials.html`);
  const video = page.locator('video[data-slug="first-speech"]');
  await video.scrollIntoViewIfNeeded();

  const seek = await video.evaluate(async (el) => {
    el.muted = true;
    await el.play();
    const seeked = new Promise((resolve) => el.addEventListener('seeked', resolve, { once: true }));
    el.currentTime = 30;
    await seeked;
    return { at: el.currentTime, seekableEnd: el.seekable.length ? el.seekable.end(el.seekable.length - 1) : 0, duration: el.duration };
  });

  // Before the fix: seekable was [0, 0] and the seek landed at 0.
  expect(seek.seekableEnd).toBeCloseTo(seek.duration, 0);
  expect(seek.at).toBeGreaterThanOrEqual(29.9);
  await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(30.2);
  expect(statuses).toContain(206);
});
