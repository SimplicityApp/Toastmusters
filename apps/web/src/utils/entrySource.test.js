import { describe, it, expect } from 'vitest';
import {
  ENTRY_SOURCE_KEY,
  ENTRY_SOURCE_MAX_AGE_MS,
  entrySource,
  readEntrySource,
  rememberEntrySource,
} from './entrySource';

describe('readEntrySource', () => {
  it('reads ?source=, then utm_campaign, then utm_source', () => {
    expect(readEntrySource('?source=email_pro_launch&utm_campaign=x')).toBe('email_pro_launch');
    expect(readEntrySource('?utm_source=newsletter&utm_campaign=2027-01-pro-launch')).toBe('2027-01-pro-launch');
    expect(readEntrySource('?utm_source=Newsletter')).toBe('newsletter');
    expect(readEntrySource('')).toBeNull();
  });

  // Nothing a link carries may put an address or a name into analytics.
  it('keeps only a short slug', () => {
    expect(readEntrySource('?source=pat%40club.example')).toBeNull();
    expect(readEntrySource('?source=Jane%20Doe')).toBeNull();
    expect(readEntrySource(`?source=${'a'.repeat(49)}`)).toBeNull();
  });
});

describe('remembering it until checkout', () => {
  const NOW = 1_800_000_000_000;

  it('remembers the latest named link for a week', () => {
    rememberEntrySource('?source=email_pro_launch', { now: NOW });
    expect(entrySource({ now: NOW + 1000 })).toBe('email_pro_launch');
    expect(entrySource({ now: NOW + ENTRY_SOURCE_MAX_AGE_MS + 1 })).toBeNull();

    rememberEntrySource('?utm_campaign=zoom_app', { now: NOW + 2000 });
    expect(entrySource({ now: NOW + 3000 })).toBe('zoom_app');
  });

  it('keeps what it had when a page names no source', () => {
    rememberEntrySource('?source=email_pro_launch', { now: NOW });
    rememberEntrySource('?signin=failed', { now: NOW + 1 });
    expect(entrySource({ now: NOW + 2 })).toBe('email_pro_launch');
  });

  it('ignores a stored value it did not write', () => {
    localStorage.setItem(ENTRY_SOURCE_KEY, '{not json');
    expect(entrySource()).toBeNull();
    localStorage.setItem(ENTRY_SOURCE_KEY, JSON.stringify({ source: 'pat@club.example', at: Date.now() }));
    expect(entrySource()).toBeNull();
  });
});
