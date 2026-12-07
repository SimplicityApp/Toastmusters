#!/usr/bin/env node
// Builds the Table Topics site under /tabletopics into a temp dir and serves
// it as static files, for e2e/tabletopics.*.spec.js. The Worker's one dynamic
// route, /tabletopics/api/match, answers 503 here (no key, as in a fresh
// checkout); specs that need answers mock it with page.route().
//
//   node e2e/serve-tabletopics.mjs [port]
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { build } from '../apps/table-topics/scripts/build.mjs';

const port = Number(process.argv[2] || process.env.PORT || 3002);
const dist = join(mkdtempSync(join(tmpdir(), 'tt-e2e-')), 'dist');
build({
  distDir: dist,
  env: { SITE_ORIGIN: `http://localhost:${port}/tabletopics`, VITE_PUBLIC_POSTHOG_KEY: '', VITE_PUBLIC_POSTHOG_HOST: '' },
});

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };

createServer((req, res) => {
  const { pathname } = new URL(req.url, `http://localhost:${port}`);
  if (pathname === '/tabletopics/api/match') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end('{"error":"Theme matching is not configured"}');
  }
  let file = join(dist, normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(404, { 'Content-Type': TYPES['.html'] });
    return res.end(readFileSync(join(dist, 'tabletopics/404.html')));
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(port, () => console.log(`Table Topics e2e server on http://localhost:${port}/tabletopics/`));
