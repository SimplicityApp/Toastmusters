import { describe, it, expect } from 'vitest';
import {
  APPROVED_COOKIE,
  DISMISSED_COOKIE,
  approvedBefore,
  installLandingRedirect,
  reconnectDismissal,
  reconnectDismissed,
  reconnectRedirect,
} from './reconnect.js';

const ONE_YEAR_SEC = 365 * 24 * 60 * 60;

function landing(url, { cookie, host } = {}) {
  const parsed = new URL(url);
  const headers = { host: host ?? parsed.host };
  if (cookie) headers.cookie = cookie;
  return [new Request(url, { headers }), parsed];
}

const setCookies = (res) => res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);

describe('approvedBefore', () => {
  it('is true only when the request carries tt_approved=1', () => {
    const marked = (cookie) => approvedBefore(new Request('https://www.example.test/', cookie ? { headers: { cookie } } : {}));

    expect(APPROVED_COOKIE).toBe('tt_approved');
    expect(marked('tt_approved=1')).toBe(true);
    expect(marked('a=b; tt_approved=1; tt_session=x.y')).toBe(true);
    expect(marked(undefined)).toBe(false);
    expect(marked('tt_session=x.y')).toBe(false);
    expect(marked('tt_approved=0')).toBe(false);
    expect(marked('tt_approved=')).toBe(false);
    expect(marked('xtt_approved=1')).toBe(false);
  });
});

describe('installLandingRedirect', () => {
  it('sends a first install to ?welcome=new', () => {
    const res = installLandingRedirect(...landing('https://www.timer-dev.simple-tech.app/oauth/redirect?code=abc'));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/oauth/redirect?welcome=new');
  });

  it('sends a browser that already carries the mark to ?welcome=back', () => {
    const res = installLandingRedirect(...landing('https://www.timer-dev.simple-tech.app/oauth/redirect?code=abc', { cookie: 'tt_approved=1' }));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/oauth/redirect?welcome=back');
  });

  // Zoom's one-time code is a live credential: it must not survive into the
  // address bar, browser history or an analytics pageview. Nor does anything
  // else Zoom put on the URL.
  it('drops the code and every other query parameter', () => {
    const res = installLandingRedirect(...landing('https://www.timer.simple-tech.app/oauth/redirect?code=secret-code&foo=bar'));
    const location = new URL(res.headers.get('location'));

    expect(res.headers.get('location')).not.toContain('secret-code');
    expect([...location.searchParams.keys()]).toEqual(['welcome']);
  });

  // A fresh approval starts the cycle over: the reconnect page comes back on a
  // bare / until the visitor leaves it for the homepage again.
  it('marks the browser for a year, host-only and out of reach of page JavaScript, and clears a dismissal', () => {
    for (const cookie of [undefined, 'tt_approved=1', 'tt_approved=1; tt_reconnect_dismissed=1']) {
      const res = installLandingRedirect(...landing('https://www.timer.simple-tech.app/oauth/redirect?code=abc', { cookie }));
      const cookies = setCookies(res);

      expect(cookies).toEqual([
        `tt_approved=1; Path=/; Max-Age=${ONE_YEAR_SEC}; HttpOnly; Secure; SameSite=Lax`,
        'tt_reconnect_dismissed=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
      ]);
      for (const set of cookies) expect(set).not.toMatch(/Domain=/i);
    }
  });

  // The answer depends on the request's cookie, so no cache may keep it.
  it('is never cached', () => {
    const res = installLandingRedirect(...landing('https://www.timer.simple-tech.app/oauth/redirect?code=abc'));

    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('stays on the host it was asked on', () => {
    const res = installLandingRedirect(...landing('http://localhost:8787/oauth/redirect?code=abc'));

    expect(res.headers.get('location')).toBe('http://localhost:8787/oauth/redirect?welcome=new');
  });

  // The zoom.<domain> host serves the Zoom shell for every path.
  it('leaves the zoom host alone', () => {
    for (const url of ['https://zoom.timer.simple-tech.app/oauth/redirect?code=abc', 'https://zoom.timer-dev.simple-tech.app/oauth/redirect?code=abc']) {
      expect(installLandingRedirect(...landing(url, { cookie: 'tt_approved=1' }))).toBeNull();
    }
  });
});

describe('reconnectRedirect', () => {
  const MARK = 'tt_approved=1';

  it('leaves a browser that dismissed the reconnect page on the homepage', () => {
    expect(reconnectRedirect(...landing('https://www.timer.simple-tech.app/', { cookie: 'tt_approved=1; tt_reconnect_dismissed=1' }))).toBeNull();
  });

  it('sends a marked browser opening a bare / to the reconnect page, naming the mark as its source', () => {
    const res = reconnectRedirect(...landing('https://www.timer-dev.simple-tech.app/', { cookie: MARK }));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/reconnect?source=marked_root');
  });

  it('finds the mark among other cookies', () => {
    const res = reconnectRedirect(...landing('https://www.timer.simple-tech.app/', { cookie: 'tt_session=x.y; tt_approved=1; ph_x=1' }));

    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/reconnect?source=marked_root');
  });

  // The answer depends on the request's cookie, so no cache may keep it.
  it('is never cached, and sets nothing', () => {
    const res = reconnectRedirect(...landing('https://www.timer.simple-tech.app/', { cookie: MARK }));

    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(setCookies(res)).toEqual([]);
  });

  it('stays on the host it was asked on', () => {
    const res = reconnectRedirect(...landing('http://localhost:8787/', { cookie: MARK }));

    expect(res.headers.get('location')).toBe('http://localhost:8787/reconnect?source=marked_root');
  });

  // Marketing links carry ?utm_…, and the reconnect page's own "Go to the
  // homepage" is /?home: a query string always reaches the homepage, also on a
  // reload.
  it.each(['/?home', '/?utm_source=newsletter&utm_medium=email', '/?ref=x'])('lets %s through to the homepage', (path) => {
    expect(reconnectRedirect(...landing(`https://www.timer.simple-tech.app${path}`, { cookie: MARK }))).toBeNull();
  });

  it('leaves an unmarked browser on the homepage', () => {
    for (const cookie of [undefined, 'tt_session=x.y', 'tt_approved=0', 'tt_approved=']) {
      expect(reconnectRedirect(...landing('https://www.timer.simple-tech.app/', { cookie })), String(cookie)).toBeNull();
    }
  });

  // The zoom.<domain> host serves the Zoom shell for every path, / included.
  it('leaves the zoom host alone', () => {
    for (const url of ['https://zoom.timer.simple-tech.app/', 'https://zoom.timer-dev.simple-tech.app/']) {
      expect(reconnectRedirect(...landing(url, { cookie: MARK }))).toBeNull();
    }
  });

  it.each(['/reconnect', '/timer/app', '/oauth/redirect', '/index.html', '/toastmasters-timing-chart', '/zoom/'])(
    'leaves %s alone',
    (path) => {
      expect(reconnectRedirect(...landing(`https://www.timer.simple-tech.app${path}`, { cookie: MARK }))).toBeNull();
    },
  );
});

describe('reconnectDismissed', () => {
  it('is true only when the request carries tt_reconnect_dismissed=1', () => {
    const dismissed = (cookie) => reconnectDismissed(new Request('https://www.example.test/', cookie ? { headers: { cookie } } : {}));

    expect(DISMISSED_COOKIE).toBe('tt_reconnect_dismissed');
    expect(dismissed('tt_approved=1; tt_reconnect_dismissed=1')).toBe(true);
    expect(dismissed('tt_approved=1')).toBe(false);
    expect(dismissed('tt_reconnect_dismissed=')).toBe(false);
    expect(dismissed(undefined)).toBe(false);
  });
});

// "Go to the homepage" on the reconnect page: the choice sticks, so a healthy
// user is not sent back to the reconnect page on every visit.
describe('reconnectDismissal', () => {
  const MARK = 'tt_approved=1';
  const DISMISSED = 'tt_approved=1; tt_reconnect_dismissed=1';

  it('remembers a marked browser leaving for the homepage, and sends it to a bare /', () => {
    const res = reconnectDismissal(...landing('https://www.timer-dev.simple-tech.app/?home', { cookie: MARK }));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(setCookies(res)).toEqual([
      `tt_reconnect_dismissed=1; Path=/; Max-Age=${ONE_YEAR_SEC}; HttpOnly; Secure; SameSite=Lax`,
    ]);
  });

  it('makes the next bare / the homepage', () => {
    const res = reconnectDismissal(...landing('https://www.timer.simple-tech.app/?home', { cookie: MARK }));
    const cookie = `${MARK}; ${setCookies(res)[0].split(';')[0]}`;

    expect(reconnectRedirect(...landing('https://www.timer.simple-tech.app/', { cookie }))).toBeNull();
  });

  // Already dismissed: fall through, so the redirect to / never loops.
  it('does nothing once dismissed, or for an unmarked browser', () => {
    for (const cookie of [DISMISSED, undefined, 'tt_session=x.y']) {
      expect(reconnectDismissal(...landing('https://www.timer.simple-tech.app/?home', { cookie })), String(cookie)).toBeNull();
    }
  });

  it.each(['/', '/?home=1', '/?utm_source=newsletter', '/reconnect?home', '/timer/app'])('leaves %s alone', (path) => {
    expect(reconnectDismissal(...landing(`https://www.timer.simple-tech.app${path}`, { cookie: MARK }))).toBeNull();
  });

  it('leaves the zoom host alone', () => {
    expect(reconnectDismissal(...landing('https://zoom.timer.simple-tech.app/?home', { cookie: MARK }))).toBeNull();
  });
});
