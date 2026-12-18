import { describe, it, expect, beforeEach } from 'vitest';
import { COPY_TTL_SECONDS, handleSettingsMove, moveKey, settingsMoveMarker, settingsMoveRoleFor } from './settings-move.js';
import { mintSessionToken } from './session-token.js';
import { seenKey } from './seen.js';

const SIGNING_KEY = 'test-session-signing-key';
const OLD = 'https://zoom.timer.simple-tech.app';
const NEW = 'https://zoom.timer.toastmusters.com';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  const puts = [];
  return {
    store,
    puts,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value, options) => {
      puts.push({ key, options });
      store.set(key, value);
    },
  };
}

let kv;
let env;

beforeEach(() => {
  kv = makeKv();
  env = { PROFILES: kv, SESSION_SIGNING_KEY: SIGNING_KEY };
});

function call(origin, method, { uid, body, token, rawBody } = {}) {
  const bearer = token ?? (uid ? mintSessionToken(uid, SIGNING_KEY) : null);
  const url = new URL('/api/zoom/settings-move', origin);
  const request = new Request(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(rawBody !== undefined ? { body: rawBody } : body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handleSettingsMove(request, env, url, { now: 1_000 });
}

describe('settingsMoveRoleFor', () => {
  it('gives the old Zoom hosts the save half and the new ones the restore half', () => {
    expect(settingsMoveRoleFor('zoom.timer.simple-tech.app', env)).toBe('save');
    expect(settingsMoveRoleFor('zoom.timer-dev.simple-tech.app', env)).toBe('save');
    expect(settingsMoveRoleFor('zoom.timer.toastmusters.com', env)).toBe('restore');
    expect(settingsMoveRoleFor('zoom.timer-dev.toastmusters.com', env)).toBe('restore');
  });

  it('gives no other host a half', () => {
    for (const host of ['www.toastmusters.com', 'www.timer.simple-tech.app', 'localhost', 'zoom.timer.toastmusters.com.evil.test']) {
      expect(settingsMoveRoleFor(host, env)).toBeNull();
    }
  });

  it('is off everywhere with ZOOM_SETTINGS_MOVE "0"', () => {
    expect(settingsMoveRoleFor('zoom.timer.simple-tech.app', { ZOOM_SETTINGS_MOVE: '0' })).toBeNull();
    expect(settingsMoveRoleFor('zoom.timer.toastmusters.com', { ZOOM_SETTINGS_MOVE: '0' })).toBeNull();
  });
});

describe('settingsMoveMarker', () => {
  it('stamps the role into the shell, and nothing on other hosts', () => {
    expect(settingsMoveMarker(new URL(`${OLD}/`), env)).toBe('<meta name="tt-settings-move" content="save">');
    expect(settingsMoveMarker(new URL(`${NEW}/`), env)).toBe('<meta name="tt-settings-move" content="restore">');
    expect(settingsMoveMarker(new URL('https://www.toastmusters.com/'), env)).toBe('');
    expect(settingsMoveMarker(new URL(`${NEW}/`), { ZOOM_SETTINGS_MOVE: '0' })).toBe('');
  });
});

describe('handleSettingsMove', () => {
  it('needs a signed session on both hosts', async () => {
    expect((await call(OLD, 'PUT', { body: { settings: {} } })).status).toBe(401);
    expect((await call(NEW, 'GET')).status).toBe(401);
    const foreign = mintSessionToken('u1', 'attacker-key');
    expect((await call(NEW, 'GET', { token: foreign })).status).toBe(401);
  });

  it('answers 404 on a host with no half, and when the move is off', async () => {
    expect((await call('https://www.toastmusters.com', 'GET', { uid: 'u1' })).status).toBe(404);
    env.ZOOM_SETTINGS_MOVE = '0';
    expect((await call(NEW, 'GET', { uid: 'u1' })).status).toBe(404);
  });

  it('saves only the keys that move, under the session uid, with an expiry', async () => {
    const response = await call(OLD, 'PUT', {
      uid: 'u1',
      body: {
        settings: {
          toastmaster_role_rules: '{"Ice Breaker":[4,5,6]}',
          toastmaster_agenda: '[{"name":"Ada"}]',
          toastmaster_reports: '[{"name":"Ada"}]',
          toastmaster_session_token: 'nope',
          toastmaster_role_order: 42,
        },
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true, count: 2 });
    expect(JSON.parse(kv.store.get(moveKey('u1')))).toEqual({
      v: 1,
      savedAt: 1_000,
      settings: { toastmaster_role_rules: '{"Ice Breaker":[4,5,6]}', toastmaster_agenda: '[{"name":"Ada"}]' },
    });
    expect(kv.puts[0].options).toEqual({ expirationTtl: COPY_TTL_SECONDS });
  });

  it('never lets the new address write, so it cannot overwrite the copy with empty storage', async () => {
    expect((await call(NEW, 'PUT', { uid: 'u1', body: { settings: {} } })).status).toBe(405);
    expect(kv.store.size).toBe(0);
  });

  it('never lets the old address read', async () => {
    expect((await call(OLD, 'GET', { uid: 'u1' })).status).toBe(405);
  });

  it('refuses a body that is not JSON, has no settings object, or is too large', async () => {
    expect((await call(OLD, 'PUT', { uid: 'u1', rawBody: 'not json' })).status).toBe(400);
    expect((await call(OLD, 'PUT', { uid: 'u1', body: { settings: [] } })).status).toBe(400);
    const huge = { settings: { toastmaster_agenda: 'x'.repeat(130 * 1024) } };
    expect((await call(OLD, 'PUT', { uid: 'u1', body: huge })).status).toBe(413);
    expect(kv.store.size).toBe(0);
  });

  it('reads the copy back on the new address, and keeps it for a second computer', async () => {
    kv.store.set(moveKey('u1'), JSON.stringify({ v: 1, savedAt: 500, settings: { toastmaster_role_rules: 'r' } }));

    const first = await call(NEW, 'GET', { uid: 'u1' });
    expect(await first.json()).toEqual({ copy: { savedAt: 500, settings: { toastmaster_role_rules: 'r' } } });
    const second = await call(NEW, 'GET', { uid: 'u1' });
    expect((await second.json()).copy.settings).toEqual({ toastmaster_role_rules: 'r' });
  });

  it('reads only the session user\'s copy', async () => {
    kv.store.set(moveKey('u1'), JSON.stringify({ v: 1, savedAt: 500, settings: { toastmaster_role_rules: 'r' } }));
    const response = await call(NEW, 'GET', { uid: 'u2' });
    expect((await response.json()).copy).toBeNull();
  });

  it('with no copy, says whether the account has used the timer before', async () => {
    kv.store.set(seenKey('u1'), JSON.stringify({ firstSeen: 1 }));
    expect(await (await call(NEW, 'GET', { uid: 'u1' })).json()).toEqual({ copy: null, knownAccount: true });
    expect(await (await call(NEW, 'GET', { uid: 'u2' })).json()).toEqual({ copy: null, knownAccount: false });
    // Reading never records an account: that is the first-open endpoint's job.
    expect(kv.store.has(seenKey('u2'))).toBe(false);
  });

  it('answers 503 when the store is not bound', async () => {
    delete env.PROFILES;
    expect((await call(NEW, 'GET', { uid: 'u1' })).status).toBe(503);
  });
});
