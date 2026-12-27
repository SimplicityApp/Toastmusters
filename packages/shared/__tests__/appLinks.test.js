import {
  TOOLS,
  toolHref,
  TIMER_APP_URL,
  ZOOM_MARKETPLACE_REVIEW_URL,
  ZOOM_CLIENT_ID,
  ZOOM_INSTALL_URL,
  ZOOM_OAUTH_REDIRECT_URL,
  ZOOM_RECONNECT_HELP_URL,
  ZOOM_MANAGE_APPS_URL,
  ZOOM_SIGNIN_PERMISSION_HELP_URL,
  zoomAppDeeplink,
  PATRON_URL,
  zoomOpenableUrl,
  TUTORIALS_URL,
  PATRON_REDIRECT_URL,
} from '../appLinks.js';
import * as shared from '../index.js';

describe('TOOLS registry', () => {
  it('lists at least the timer and the Table Topics generator', () => {
    const slugs = TOOLS.map((tool) => tool.slug);
    expect(slugs).toContain('timer');
    expect(slugs).toContain('table-topics');
  });

  it('has a unique slug per tool', () => {
    const slugs = TOOLS.map((tool) => tool.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('gives every tool a name, a tagline and an https URL without a trailing slash', () => {
    for (const tool of TOOLS) {
      expect(tool.name, tool.slug).toBeTruthy();
      expect(tool.tagline, tool.slug).toBeTruthy();
      expect(tool.url, tool.slug).toMatch(/^https:\/\//);
      expect(tool.url, tool.slug).not.toMatch(/\/$/);
    }
  });
});

// Speaker Passport counts a visit only when `from` is exactly `timer` or
// `table-topics`, so a slash after the query ("?from=timer/") would lose it.
describe('toolHref', () => {
  const tool = (slug) => TOOLS.find((entry) => entry.slug === slug);

  it.each(['timer', 'table-topics'])('tells Speaker Passport the visit came from %s', (from) => {
    const href = toolHref(tool('speaker-passport'), from);

    expect(href).toBe(`https://passport.toastmusters.com/?from=${from}`);
    expect(new URL(href).searchParams.get('from')).toBe(from);
  });

  it('links the other tools at their trailing slash, with no query', () => {
    expect(toolHref(tool('timer'), 'table-topics')).toBe('https://www.toastmusters.com/');
    expect(toolHref(tool('table-topics'), 'timer')).toBe('https://www.toastmusters.com/tabletopics/');
  });
});

describe('TIMER_APP_URL', () => {
  it('lives under the timer tool URL', () => {
    const timer = TOOLS.find((tool) => tool.slug === 'timer');
    expect(TIMER_APP_URL.startsWith(`${timer.url}/`)).toBe(true);
  });
});

describe('ZOOM_MARKETPLACE_REVIEW_URL', () => {
  it('is still exported', () => {
    expect(ZOOM_MARKETPLACE_REVIEW_URL).toMatch(/^https:\/\/marketplace\.zoom\.us\//);
  });
});

describe('ZOOM_INSTALL_URL', () => {
  it('is a Zoom authorization URL carrying the production client id', () => {
    const url = new URL(ZOOM_INSTALL_URL);

    expect(url.origin + url.pathname).toBe('https://zoom.us/oauth/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(ZOOM_CLIENT_ID);
  });

  // Zoom matches the redirect URI against the registered value, so a typo here
  // fails the install with a Zoom error page and no way back.
  it('redirects to the registered callback, which the web app owns', () => {
    expect(new URL(ZOOM_INSTALL_URL).searchParams.get('redirect_uri')).toBe(ZOOM_OAUTH_REDIRECT_URL);
    expect(ZOOM_OAUTH_REDIRECT_URL).toMatch(/^https:\/\/[^/]+\/oauth\/redirect$/);
  });
});

describe('zoomAppDeeplink', () => {
  const DEV_INSTALL_URL =
    'https://zoom.us/oauth/authorize?response_type=code&client_id=kgpoX2A6TY2BvdctzK9iw' +
    '&redirect_uri=https://www.timer-dev.simple-tech.app/oauth/redirect';

  it('opens the production app from the production install URL', () => {
    expect(zoomAppDeeplink(ZOOM_INSTALL_URL)).toBe(
      `https://marketplace.zoom.us/zoomapp/${ZOOM_CLIENT_ID}/context/meeting/target/launch/deeplink`,
    );
  });

  // The dev build's "Open Zoom app" must name the same app its "Add to Zoom"
  // just authorized, or a dev tester lands in the production app.
  it('opens the app whose client id the install URL carries', () => {
    expect(zoomAppDeeplink(DEV_INSTALL_URL)).toBe(
      'https://marketplace.zoom.us/zoomapp/kgpoX2A6TY2BvdctzK9iw/context/meeting/target/launch/deeplink',
    );
  });

  it.each([undefined, '', 'not a url', 'https://marketplace.zoom.us/apps/sWHvcm4YShyr6SXQQI8DFw'])(
    'falls back to the production app for %j',
    (installUrl) => {
      expect(zoomAppDeeplink(installUrl)).toContain(`/zoomapp/${ZOOM_CLIENT_ID}/`);
    },
  );
});

describe('ZOOM_RECONNECT_HELP_URL', () => {
  it('points at the support page section that explains a dropped install', () => {
    expect(ZOOM_RECONNECT_HELP_URL).toMatch(/\/support#lost-access$/);
  });
});

describe('ZOOM_MANAGE_APPS_URL', () => {
  it('is a page on the Zoom App Marketplace', () => {
    expect(new URL(ZOOM_MANAGE_APPS_URL).origin).toBe('https://marketplace.zoom.us');
  });
});

describe('ZOOM_SIGNIN_PERMISSION_HELP_URL', () => {
  it('points at the support page section that explains the sign-in permission', () => {
    expect(ZOOM_SIGNIN_PERMISSION_HELP_URL).toMatch(/^https:\/\/[^/]+\/support#zoom-permission$/);
  });

  // The two help links share a host, so a domain move cannot strand one of them.
  it('lives on the same host as the reconnect help', () => {
    expect(new URL(ZOOM_SIGNIN_PERMISSION_HELP_URL).origin).toBe(new URL(ZOOM_RECONNECT_HELP_URL).origin);
  });
});

// #160: the "Buy me a coffee" patron link. A thank-you only: it unlocks nothing.
describe('PATRON_URL and PATRON_REDIRECT_URL', () => {
  it('points the web links at the owner\'s Buy Me a Coffee page', () => {
    expect(PATRON_URL).toBe('https://buymeacoffee.com/shuhao');
  });

  // zoomSdk.openUrl only opens allow-listed domains; toastmusters.com is on the
  // list, buymeacoffee.com is not, so the Zoom app goes through the redirect.
  it('sends the Zoom app through the allow-listed toastmusters.com redirect', () => {
    expect(PATRON_REDIRECT_URL).toBe('https://www.toastmusters.com/coffee');
    expect(new URL(PATRON_REDIRECT_URL).origin).toBe(new URL(TIMER_APP_URL).origin);
  });

  it('exports both from @toastmaster-timer/shared', () => {
    expect(shared.PATRON_URL).toBe('https://buymeacoffee.com/shuhao');
    expect(shared.PATRON_REDIRECT_URL).toBe('https://www.toastmusters.com/coffee');
  });
});

// The Marketplace allow list matches a host exactly: it names toastmusters.com,
// not www.toastmusters.com, and in production every www link the Zoom app
// opened stopped at Zoom's "Accessing Untrusted Web Site" page (2026-12-07).
describe('zoomOpenableUrl', () => {
  it.each([
    [PATRON_REDIRECT_URL, 'https://toastmusters.com/coffee'],
    [TUTORIALS_URL, 'https://toastmusters.com/tutorials'],
    [TIMER_APP_URL, 'https://toastmusters.com/timer/app'],
  ])('moves %s to the allow-listed apex host', (url, expected) => {
    expect(zoomOpenableUrl(url)).toBe(expected);
  });

  it('keeps the path, query and hash', () => {
    expect(zoomOpenableUrl('https://www.toastmusters.com/timer/app?topic=a%20b#start')).toBe(
      'https://toastmusters.com/timer/app?topic=a%20b#start'
    );
  });

  it.each([
    ZOOM_MARKETPLACE_REVIEW_URL,
    'https://checkout.stripe.com/c/pay/cs_test_123',
    'https://www.timer.simple-tech.app/club/admin',
    'https://toastmusters.com/coffee',
    'https://www.toastmusters.com.example.net/coffee',
    PATRON_URL,
  ])('leaves %s alone', (url) => {
    expect(zoomOpenableUrl(url)).toBe(url);
  });

  it('returns a string that is not a URL unchanged', () => {
    expect(zoomOpenableUrl('not a url')).toBe('not a url');
  });

  it('is exported from @toastmaster-timer/shared', () => {
    expect(shared.zoomOpenableUrl).toBe(zoomOpenableUrl);
  });
});
