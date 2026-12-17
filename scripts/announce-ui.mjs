#!/usr/bin/env node
/**
 * A control page for the announcement email, on this machine only: write the
 * email with a live preview, count who it reaches, send a test, send or
 * schedule it, and call a scheduled send back. The same steps as
 * scripts/announce.mjs (docs/EMAIL_ANNOUNCEMENTS.md), with buttons.
 *
 *   npm run email                      production
 *   npm run email -- --env dev         dev
 *   npm run email -- --port 4800 --no-open
 *
 * Needs `npx wrangler login` (it reads the contacts through wrangler) and
 * Node 22. The keys can be typed into the page, or set beforehand as
 * RESEND_API_KEY, UNSUBSCRIBE_SIGNING_KEY and ANNOUNCE_POSTAL_ADDRESS (and,
 * to count sends in PostHog, POSTHOG_API_KEY); on a Mac the two keys are also
 * read from the Keychain (scripts/lib/keychain.mjs). Stop it
 * with Ctrl+C; the keys go with it.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnnounceApp } from './lib/announce-server.mjs';
import { keysFor } from './lib/keychain.mjs';
import { posthogKeyFromEnv } from './lib/posthog-events.mjs';
import { resendSender } from './lib/resend.mjs';
import { rootOrigin, wranglerKv } from './lib/wrangler-kv.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const USAGE = 'Usage: npm run email -- [--env production|dev] [--port <n>] [--no-open]';

function parseArgs(argv) {
  const options = { env: 'production', port: 4747, open: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-open') options.open = false;
    else if (arg === '--env' || arg === '--port') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value.\n${USAGE}`);
      options[arg.slice(2)] = value;
      i += 1;
    } else if (arg === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`Unknown option: ${arg}\n${USAGE}`);
  }
  if (options.env !== 'production' && options.env !== 'dev') throw new Error(`--env is production or dev.\n${USAGE}`);
  options.port = Number(options.port);
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) throw new Error(`--port is a port number.\n${USAGE}`);
  return options;
}

function openBrowser(url) {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // The address is printed; opening it by hand is enough.
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const keys = keysFor(options.env);
  const app = createAnnounceApp({
    env: options.env,
    origin: rootOrigin(options.env, join(repoRoot, 'wrangler.jsonc')),
    store: wranglerKv({ env: options.env }),
    campaignsDir: join(here, 'announcements'),
    page: readFileSync(join(here, 'announce-ui.html'), 'utf8'),
    providerFor: (apiKey) => resendSender({ apiKey }),
    settings: {
      postalAddress: process.env.ANNOUNCE_POSTAL_ADDRESS,
      signingKey: keys.signingKey,
      apiKey: keys.apiKey,
      posthogKey: posthogKeyFromEnv(),
    },
    log: (line) => console.log(`[${new Date().toLocaleTimeString()}] ${line}`),
  });

  const server = createServer(app.handler);
  server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${options.port} is taken; try --port 4800.` : error.message);
    process.exit(1);
  });
  // 127.0.0.1 only: nothing else on the network can reach it.
  server.listen(options.port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/#${app.token}`;
    const where = (from) => ({ environment: 'from the environment', keychain: 'from the Keychain', none: 'not set' })[from];
    console.log(`Announcement email control page (${options.env}):\n  ${url}`);
    console.log(`Signing key ${where(keys.from.signingKey)}; Resend key ${where(keys.from.apiKey)}.`);
    console.log('Keep this window open while you use it; Ctrl+C stops it and forgets the keys.');
    if (options.open) openBrowser(url);
  });
}

try {
  main();
} catch (error) {
  console.error(error?.message || error);
  process.exit(2);
}
