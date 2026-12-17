import { register } from 'node:module';
import { defineConfig, devices } from '@playwright/test';

// The Worker imports `cloudflare:workers` (worker/club-places.js); outside
// workerd it resolves to the test stub, as in vitest.
register('./e2e/support/cloudflare-workers-hooks.mjs', import.meta.url);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // GitHub's runners for a public repo have 4 vCPUs: 3 workers, and a core for the 3 dev
  // servers. One worker ran 433 tests in 15 minutes. Locally: half the cores.
  workers: process.env.CI ? 3 : undefined,
  // On CI, `list` too: each test and its time in the job's log.
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'html',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'web',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:3001' },
      testMatch: /web\..*\.spec\.js/,
    },
    {
      name: 'zoom',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:3000' },
      testMatch: /zoom\..*\.spec\.js/,
    },
    {
      // The same Zoom specs in WebKit. Zoom's macOS client shows apps in WKWebView, its Windows
      // client in WebView2 or CEF (both Chromium): https://developers.zoom.us/docs/zoom-apps/architecture/
      // ("Embedded browser versions"). This catches an engine difference in CI instead of in the
      // real client on a Mac. Playwright's WebKit is the engine, not Apple's WKWebView build.
      name: 'zoom-webkit',
      use: { ...devices['Desktop Safari'], baseURL: 'http://localhost:3000' },
      testMatch: /zoom\..*\.spec\.js/,
    },
    {
      // The static Table Topics site, built under /tabletopics (e2e/serve-tabletopics.mjs).
      name: 'tabletopics',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:3002' },
      testMatch: /tabletopics\..*\.spec\.js/,
    },
  ],
  webServer: [
    {
      command: 'npm run dev:web',
      url: 'http://localhost:3001',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run dev:zoom',
      url: 'http://localhost:3000',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'node e2e/serve-tabletopics.mjs 3002',
      url: 'http://localhost:3002/tabletopics/',
      reuseExistingServer: !process.env.CI,
    },
  ],
});
