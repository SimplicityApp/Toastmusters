import { describe, it, expect, beforeEach } from 'vitest';
import {
  SETTINGS_MOVE_KEYS,
  cleanMovableSettings,
  readMovableSettings,
  settingsMoveRole,
} from '../settingsMove.js';
import { SYNCED_KEYS } from '../profileMerge.js';

beforeEach(() => localStorage.clear());

describe('SETTINGS_MOVE_KEYS', () => {
  it('carries every synced setting except the card artwork', () => {
    const artwork = ['toastmaster_custom_card_images', 'toastmaster_card_asset_hashes'];
    for (const key of SYNCED_KEYS) {
      if (artwork.includes(key)) expect(SETTINGS_MOVE_KEYS).not.toContain(key);
      else expect(SETTINGS_MOVE_KEYS).toContain(key);
    }
  });

  it('carries a club member\'s choice of the club\'s rules and cards or their own', () => {
    expect(SETTINGS_MOVE_KEYS).toContain('toastmaster_preset_source');
    expect(SETTINGS_MOVE_KEYS).toContain('toastmaster_card_source');
  });

  it('never carries reports, the session token or the move\'s own bookkeeping', () => {
    for (const key of [
      'toastmaster_reports',
      'toastmaster_session_token',
      'toastmaster_settings_move',
      'toastmaster_settings_move_saved',
      'toastmaster_own_background',
      'toastmaster_sound_settings',
    ]) {
      expect(SETTINGS_MOVE_KEYS).not.toContain(key);
    }
  });
});

describe('settingsMoveRole', () => {
  it('maps the old Zoom hosts to save and the new ones to restore', () => {
    expect(settingsMoveRole('zoom.timer.simple-tech.app')).toBe('save');
    expect(settingsMoveRole('ZOOM.TIMER-DEV.SIMPLE-TECH.APP')).toBe('save');
    expect(settingsMoveRole('zoom.timer.toastmusters.com')).toBe('restore');
    expect(settingsMoveRole('zoom.timer-dev.toastmusters.com')).toBe('restore');
  });

  it('gives every other host nothing', () => {
    for (const host of ['', 'localhost', 'www.toastmusters.com', 'zoom.timer.toastmusters.com.example', 'xzoom.timer.simple-tech.app']) {
      expect(settingsMoveRole(host)).toBeNull();
    }
  });
});

describe('readMovableSettings', () => {
  it('reads the movable keys this device holds, as stored strings', () => {
    localStorage.setItem('toastmaster_role_rules', '{"a":1}');
    localStorage.setItem('toastmaster_agenda', '[]');
    localStorage.setItem('toastmaster_reports', '[{"x":1}]');

    expect(readMovableSettings()).toEqual({ toastmaster_role_rules: '{"a":1}', toastmaster_agenda: '[]' });
  });

  it('is empty for an empty device, or no storage', () => {
    expect(readMovableSettings()).toEqual({});
    expect(readMovableSettings(null)).toEqual({});
  });
});

describe('cleanMovableSettings', () => {
  it('keeps known keys with string values and drops everything else', () => {
    expect(
      cleanMovableSettings({
        toastmaster_role_rules: 'r',
        toastmaster_reports: 'nope',
        toastmaster_agenda: 7,
        __proto__: { toastmaster_prompts: 'p' },
      })
    ).toEqual({ toastmaster_role_rules: 'r' });
  });

  it('answers null for anything that is not an object', () => {
    expect(cleanMovableSettings(null)).toBeNull();
    expect(cleanMovableSettings([])).toBeNull();
    expect(cleanMovableSettings('x')).toBeNull();
  });
});
