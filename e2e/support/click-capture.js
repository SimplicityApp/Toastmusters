import { gunzipSync } from 'node:zlib';

// posthog-js for real in a spec (#255): the app's own init, with a test key and
// a host this file answers, so nothing leaves the machine. Everywhere else in
// the e2e run analytics is off (no key in CI, and posthog-js sends nothing from
// an automated browser).

const HOST = 'https://posthog.e2e.invalid';

function decode(buffer) {
  if (!buffer) return [];
  const raw = buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer;
  let text = raw.toString('utf8');
  if (text.startsWith('data=')) {
    text = Buffer.from(decodeURIComponent(text.slice(5)), 'base64').toString('utf8');
  }
  const body = JSON.parse(text);
  return Array.isArray(body) ? body : body.batch ?? [body];
}

/** Call before the first goto. Returns the list the events land in. */
export async function captureAnalytics(page) {
  const events = [];
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    // Headless Chromium names itself here, which posthog-js takes for a bot.
    if ('userAgentData' in Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
    }
  });
  await page.route('**/src/utils/posthog.js*', async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replaceAll('import.meta.env.VITE_PUBLIC_POSTHOG_KEY', '"phc_e2e"')
      .replaceAll('import.meta.env.VITE_PUBLIC_POSTHOG_HOST', JSON.stringify(HOST));
    await route.fulfill({ response, body: source });
  });
  await page.route(`${HOST}/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (pathname.endsWith('.js')) return route.fulfill({ status: 404, headers });
    if (/^\/(e|i\/v0\/e)\/$/.test(pathname) && request.method() === 'POST') {
      events.push(...decode(request.postDataBuffer()));
    }
    // posthog-js holds autocapture back until its remote config allows it.
    return route.fulfill({ headers, json: { autocapture_opt_out: false, supportedCompression: [] } });
  });
  return events;
}

/** The control names of the captured events of one type, in order. */
export const controls = (events, type) =>
  events.filter((event) => event.event === type).map((event) => event.properties.control);

/** Only what the click capture sends: the apps' own events are not its business. */
export const clicks = (events) => events.filter((event) => ['$autocapture', '$rageclick'].includes(event.event));
