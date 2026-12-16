import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { notifyLocalWrite, resetLocalWriteListeners } from '@toastmaster-timer/shared';
import {
  SETTINGS_MOVE_NOTICES,
  SETTINGS_MOVE_SAVED_KEY,
  SETTINGS_MOVE_STATE_KEY,
  readSettingsMoveRole,
  readSettingsMoveState,
  reportSettingsMove,
  restoreMovedSettings,
  settingsMoveNotices,
  shouldHoldForRestore,
  startSettingsMoveSave,
} from './settingsMove';

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
const identified = Promise.resolve({ identified: true, uid: 'u1', token: 'tok' });

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  resetLocalWriteListeners();
});

describe('readSettingsMoveRole', () => {
  it('reads the role the Worker stamped into the shell', () => {
    document.head.innerHTML = '<meta name="tt-settings-move" content="restore">';
    expect(readSettingsMoveRole()).toBe('restore');
    document.head.innerHTML = '<meta name="tt-settings-move" content="save">';
    expect(readSettingsMoveRole()).toBe('save');
  });

  it('is null with no marker or an unknown value', () => {
    expect(readSettingsMoveRole()).toBeNull();
    document.head.innerHTML = '<meta name="tt-settings-move" content="both">';
    expect(readSettingsMoveRole()).toBeNull();
  });
});

describe('shouldHoldForRestore', () => {
  it('holds only on the new address, on a device that started empty, once', () => {
    expect(shouldHoldForRestore({ role: 'restore', fresh: true })).toBe(true);
    expect(shouldHoldForRestore({ role: 'restore', fresh: false })).toBe(false);
    expect(shouldHoldForRestore({ role: 'save', fresh: true })).toBe(false);
    expect(shouldHoldForRestore({ role: null, fresh: true })).toBe(false);
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'none' }));
    expect(shouldHoldForRestore({ role: 'restore', fresh: true })).toBe(false);
  });
});

describe('restoreMovedSettings', () => {
  it('writes the copy\'s movable keys with the session token, and records it', async () => {
    const fetchImpl = vi.fn(async () =>
      ok({ copy: { savedAt: 500, settings: { toastmaster_role_rules: 'r', toastmaster_agenda: 'a', toastmaster_reports: 'x' } } })
    );

    const outcome = await restoreMovedSettings({ identity: identified, getToken: () => 'tok', fetchImpl, now: () => 1_000 });

    expect(outcome).toBe('restored');
    expect(fetchImpl).toHaveBeenCalledWith('/api/zoom/settings-move', expect.objectContaining({
      method: 'GET',
      headers: { Authorization: 'Bearer tok' },
    }));
    expect(localStorage.getItem('toastmaster_role_rules')).toBe('r');
    expect(localStorage.getItem('toastmaster_agenda')).toBe('a');
    expect(localStorage.getItem('toastmaster_reports')).toBeNull();
    expect(readSettingsMoveState()).toEqual({ state: 'restored', count: 2, savedAt: 500, at: 1_000, reported: false });
  });

  it('with no copy, records whether the account is known', async () => {
    const fetchImpl = async () => ok({ copy: null, knownAccount: true });
    expect(await restoreMovedSettings({ identity: identified, getToken: () => 'tok', fetchImpl })).toBe('none');
    expect(readSettingsMoveState()).toMatchObject({ state: 'none', known: true });
  });

  it('skips a user Zoom did not identify, without asking the server', async () => {
    const fetchImpl = vi.fn();
    const outcome = await restoreMovedSettings({ identity: Promise.resolve({ identified: false }), fetchImpl });
    expect(outcome).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(readSettingsMoveState()).toMatchObject({ state: 'skipped', reason: 'not_identified' });
  });

  it('treats a 404 as the move being off: nothing to bring', async () => {
    const outcome = await restoreMovedSettings({ identity: identified, getToken: () => 'tok', fetchImpl: async () => status(404) });
    expect(outcome).toBe('none');
    expect(readSettingsMoveState()).toMatchObject({ state: 'none', known: false, reason: 'off' });
  });

  it('fails on a server error or a network error', async () => {
    expect(await restoreMovedSettings({ identity: identified, getToken: () => 'tok', fetchImpl: async () => status(500) })).toBe('failed');
    expect(readSettingsMoveState()).toMatchObject({ state: 'failed', reason: 'http_500' });

    localStorage.clear();
    const fetchImpl = async () => { throw new TypeError('offline'); };
    expect(await restoreMovedSettings({ identity: identified, getToken: () => 'tok', fetchImpl })).toBe('failed');
    expect(readSettingsMoveState()).toMatchObject({ state: 'failed', reason: 'error' });
  });

  it('fails when the session does not answer in time', async () => {
    vi.useFakeTimers();
    const pending = restoreMovedSettings({ identity: new Promise(() => {}), timeoutMs: 5000, fetchImpl: vi.fn() });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBe('failed');
    expect(readSettingsMoveState()).toMatchObject({ state: 'failed', reason: 'session_timeout' });
  });

  it('fails when the request does not answer in time', async () => {
    vi.useFakeTimers();
    const pending = restoreMovedSettings({
      identity: identified,
      getToken: () => 'tok',
      timeoutMs: 5000,
      fetchImpl: () => new Promise(() => {}),
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBe('failed');
    expect(readSettingsMoveState()).toMatchObject({ state: 'failed', reason: 'request_timeout' });
  });
});

describe('reportSettingsMove', () => {
  it('sends the outcome once', () => {
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'restored', count: 3, reported: false }));
    const track = vi.fn();

    reportSettingsMove(track);
    reportSettingsMove(track);

    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('settings_move_restore', { outcome: 'restored', settings_count: 3 });
  });

  it('sends nothing when no restore ran', () => {
    const track = vi.fn();
    reportSettingsMove(track);
    expect(track).not.toHaveBeenCalled();
  });
});

describe('startSettingsMoveSave', () => {
  function setup(fetchImpl = vi.fn(async () => ok({ saved: true }))) {
    const onFirstSave = vi.fn();
    const stop = startSettingsMoveSave({ getToken: () => 'tok', fetchImpl, onFirstSave, debounceMs: 100, intervalMs: 60_000 });
    return { fetchImpl, onFirstSave, stop };
  }

  it('sends the movable settings at once, even when there are none', async () => {
    vi.useFakeTimers();
    const { fetchImpl, onFirstSave, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/zoom/settings-move');
    expect(init.method).toBe('PUT');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({ settings: {} });
    expect(onFirstSave).toHaveBeenCalledWith(0);
    expect(JSON.parse(localStorage.getItem(SETTINGS_MOVE_SAVED_KEY)).fingerprint).toMatch(/^[0-9a-f]{8}$/);
    stop();
  });

  it('sends again after a setting changes, and not when nothing did', async () => {
    vi.useFakeTimers();
    const { fetchImpl, onFirstSave, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);

    localStorage.setItem('toastmaster_role_rules', 'r2');
    notifyLocalWrite('toastmaster_role_rules');
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ settings: { toastmaster_role_rules: 'r2' } });

    // A key that does not move, and the backstop with nothing changed.
    notifyLocalWrite('toastmaster_reports');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onFirstSave).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not remember a copy the server refused, so the next try sends it', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => status(500));
    const { stop } = setup(fetchImpl);
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem(SETTINGS_MOVE_SAVED_KEY)).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    stop();
  });

  it('sends nothing without a session token', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn();
    const stop = startSettingsMoveSave({ getToken: () => null, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).not.toHaveBeenCalled();
    stop();
  });

  it('flushes with keepalive when the panel is hidden', async () => {
    vi.useFakeTimers();
    const { fetchImpl, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);

    localStorage.setItem('toastmaster_prompts', 'p');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].keepalive).toBe(true);
    stop();
  });
});

describe('settingsMoveNotices', () => {
  it('on the new address, says the restore failed', () => {
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'failed' }));
    expect(settingsMoveNotices({ role: 'restore' })).toEqual([SETTINGS_MOVE_NOTICES.failed]);
  });

  it('on the new address, says things may be missing only to a known account with no copy', () => {
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'none', known: true }));
    expect(settingsMoveNotices({ role: 'restore' })).toEqual([SETTINGS_MOVE_NOTICES.missing]);
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'none', known: false }));
    expect(settingsMoveNotices({ role: 'restore' })).toEqual([]);
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'restored', count: 4 }));
    expect(settingsMoveNotices({ role: 'restore' })).toEqual([]);
  });

  it('on the old address, warns that past reports will not move', () => {
    expect(settingsMoveNotices({ role: 'save' })).toEqual([]);
    localStorage.setItem('toastmaster_reports', '[]');
    expect(settingsMoveNotices({ role: 'save' })).toEqual([]);
    localStorage.setItem('toastmaster_reports', '[{"name":"Ada"}]');
    expect(settingsMoveNotices({ role: 'save' })).toEqual([SETTINGS_MOVE_NOTICES.reports]);
  });

  it('says nothing anywhere else', () => {
    localStorage.setItem('toastmaster_reports', '[{"name":"Ada"}]');
    localStorage.setItem(SETTINGS_MOVE_STATE_KEY, JSON.stringify({ state: 'failed' }));
    expect(settingsMoveNotices({ role: null })).toEqual([]);
  });
});
