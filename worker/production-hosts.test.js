// The production hosts the Zoom Marketplace knows, kept in step across the
// places that name them (#81). Zoom compares an OAuth redirect_uri byte for
// byte, so a link that names a host the Worker no longer finishes sign-in on
// fails only in the real client, after the code has been spent.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  ZOOM_CLIENT_ID,
  ZOOM_INSTALL_URL,
  ZOOM_OAUTH_REDIRECT_URL,
  ZOOM_RECONNECT_HELP_URL,
  ZOOM_SIGNIN_PERMISSION_HELP_URL,
} from '../packages/shared/appLinks.js';
import { zoomAuthorizeUrl } from './auth.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * wrangler.jsonc as data. As in worker/flags.test.js: comments always sit on
 * their own line, and the file holds URLs, so only whole-line `//` comments
 * are stripped.
 */
function readWranglerConfig() {
  const source = readFileSync(join(repoRoot, 'wrangler.jsonc'), 'utf8');
  return JSON.parse(source.replace(/^\s*\/\/.*$/gm, ''));
}

const config = readWranglerConfig();
const prod = config.vars;
const hostOf = (url) => new URL(url).host;
const routeHosts = (routes) => routes.map((r) => r.pattern);

describe('production hosts', () => {
  // The Marketplace values saved for the December 2026 review, live since Zoom
  // approved it (docs/ZOOM_SUBMISSION_2026-12.md, section 2).
  it('names the toastmusters.com web host and Home URL', () => {
    expect(prod.WEB_ORIGIN).toBe('https://www.toastmusters.com');
    expect(prod.ZOOM_APP_HOME_URL).toBe('https://zoom.timer.toastmusters.com');
  });

  it('serves WEB_ORIGIN and the Home URL from this Worker, in each environment', () => {
    for (const [name, block] of [['production', config], ['dev', config.env.dev]]) {
      const hosts = routeHosts(block.routes);
      expect(hosts, `${name} WEB_ORIGIN`).toContain(hostOf(block.vars.WEB_ORIGIN));
      expect(hosts, `${name} ZOOM_APP_HOME_URL`).toContain(hostOf(block.vars.ZOOM_APP_HOME_URL));
    }
  });

  // The shell's install link (stamped from WEB_ORIGIN) and the bundle's
  // fallback (ZOOM_INSTALL_URL) must send a new install to the same place.
  it('builds the shared install link on the redirect the Worker stamps', () => {
    expect(ZOOM_OAUTH_REDIRECT_URL).toBe(`${prod.WEB_ORIGIN}/oauth/redirect`);
    const stamped = zoomAuthorizeUrl({ ZOOM_CLIENT_ID, WEB_ORIGIN: prod.WEB_ORIGIN });
    expect(stamped.toString()).toBe(ZOOM_INSTALL_URL);
  });

  // /support is one of the pages served on the main site (ROOT_TO_ZOOM_REWRITES).
  it('opens the help links on the main site', () => {
    expect(new URL(ZOOM_RECONNECT_HELP_URL).origin).toBe(prod.ROOT_ORIGIN);
    expect(new URL(ZOOM_SIGNIN_PERMISSION_HELP_URL).origin).toBe(prod.ROOT_ORIGIN);
  });

  // Static pages cannot import the constant, so they spell the link out.
  it.each(['apps/zoom-app/public/support.html', 'apps/web/index.html'])(
    'spells out the same redirect in %s',
    (file) => {
      const html = readFileSync(join(repoRoot, file), 'utf8');
      const redirects = [...html.matchAll(/redirect_uri=([^"&\s]+)/g)].map((m) => decodeURIComponent(m[1]));
      expect(redirects.length).toBeGreaterThan(0);
      for (const redirect of redirects) expect(redirect).toBe(ZOOM_OAUTH_REDIRECT_URL);
    }
  );
});
