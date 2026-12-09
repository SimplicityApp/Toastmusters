import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Blob as NodeBlob } from 'node:buffer';

const KEY = 'toastmaster_custom_card_images';
const GREEN_DATA_URL = `data:image/jpeg;base64,${btoa('green-pixels')}`;
const RED_DATA_URL = `data:image/png;base64,${btoa('red-pixels')}`;

// The module holds per-session state (settings cache, object-URL cache, the
// one-shot init promise), so every test imports a fresh copy. IndexedDB and
// localStorage persist across those reloads unless a test clears them —
// exactly like a page reload in the browser.
//
// A fresh copy also restarts the load-time hold on custom cards
// (customCardSetsPending). Tests that are not about the hold start with it
// over; `{ hold: true }` keeps it running, as on a real load.
async function loadModule({ hold = false } = {}) {
  vi.resetModules();
  const mod = await import('../cardImages.js');
  if (!hold) mod.resetCustomCardHoldForTests(0);
  return mod;
}

beforeEach(() => {
  localStorage.clear();
  globalThis.indexedDB = new IDBFactory();
  // fake-indexeddb's structured clone does not recognize jsdom's Blob (it
  // stores an empty object); Node's Blob round-trips. Browsers are fine.
  globalThis.Blob = NodeBlob;
  // jsdom has no object URLs; the module only passes them to consumers.
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:test/${++n}`);
  URL.revokeObjectURL = vi.fn();
});

describe('CARD_COLORS / DEFAULT_CARD_SETS', () => {
  it('covers the four card phases with two complete built-in sets, classic first', async () => {
    const { CARD_COLORS, DEFAULT_CARD_SETS } = await loadModule();
    expect(CARD_COLORS).toEqual(['blue', 'green', 'yellow', 'red']);
    expect(DEFAULT_CARD_SETS.map((set) => set.id)).toEqual(['classic', 'modern']);
    for (const set of DEFAULT_CARD_SETS) {
      for (const color of CARD_COLORS) {
        expect(set.files[color]).toMatch(/^timer-.*\.png$/);
      }
    }
  });
});

describe('settings metadata', () => {
  it('defaults to the classic set when nothing is stored', async () => {
    const mod = await loadModule();
    expect(mod.getCardImageSettings()).toEqual({ selectedSetId: 'classic', customSets: [] });
  });

  it('defaults for corrupted JSON', async () => {
    localStorage.setItem(KEY, '{not json');
    const mod = await loadModule();
    expect(mod.getCardImageSettings()).toEqual({ selectedSetId: 'classic', customSets: [] });
  });

  it('persists a built-in selection and refuses unknown set ids', async () => {
    const mod = await loadModule();
    expect(mod.selectCardSet('modern')).toBe(true);
    expect(mod.selectCardSet('custom-9')).toBe(false);
    const reloaded = await loadModule();
    expect(reloaded.getCardImageSettings().selectedSetId).toBe('modern');
  });

  it('removes the storage key when back to the default with no custom sets', async () => {
    const mod = await loadModule();
    mod.selectCardSet('modern');
    mod.selectCardSet('classic');
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe('custom sets over IndexedDB', () => {
  it('adds a set: stores blobs, selects it, and resolves its colors', async () => {
    const mod = await loadModule();
    const id = await mod.addCustomCardSet({ green: new Blob(['g'], { type: 'image/jpeg' }) });
    expect(id).toBe('custom-1');
    expect(mod.getCardImageSettings()).toEqual({
      selectedSetId: 'custom-1',
      customSets: [{ id: 'custom-1', colors: ['green'] }],
    });
    expect(mod.resolveCardImage('green')).toEqual({ url: expect.stringMatching(/^blob:/) });
    // A color the set has no upload for falls back to the classic file.
    expect(mod.resolveCardImage('red')).toEqual({ file: 'timer-red-background.png' });
    expect(mod.getCustomCardImage('custom-1', 'green')).toMatch(/^blob:/);
  });

  it('rejects a set with no images and non-Blob values', async () => {
    const mod = await loadModule();
    expect(await mod.addCustomCardSet({})).toBeNull();
    expect(await mod.addCustomCardSet({ green: GREEN_DATA_URL })).toBeNull();
  });

  it('reloads stored blobs on the next session', async () => {
    const first = await loadModule();
    await first.addCustomCardSet({ green: new Blob(['g'], { type: 'image/jpeg' }) });

    const second = await loadModule();
    // Before init, the custom selection resolves to the built-in fallback.
    expect(second.resolveCardImage('green')).toEqual({ file: 'timer-green-background.png' });
    await second.initCardImages();
    expect(second.resolveCardImage('green')).toEqual({ url: expect.stringMatching(/^blob:/) });
  });

  it('deletes a set, returning selection to the default and dropping its blobs', async () => {
    const first = await loadModule();
    await first.addCustomCardSet({ green: new Blob(['g'], { type: 'image/jpeg' }) });
    expect(await first.deleteCustomCardSet('custom-1')).toBe(true);
    expect(await first.deleteCustomCardSet('custom-1')).toBe(false);
    expect(first.getCardImageSettings()).toEqual({ selectedSetId: 'classic', customSets: [] });
    expect(localStorage.getItem(KEY)).toBeNull();

    const second = await loadModule();
    await second.initCardImages();
    expect(second.getCustomCardImage('custom-1', 'green')).toBeNull();
  });

  it('assigns the first free custom id', async () => {
    const mod = await loadModule();
    expect(mod.nextCustomSetId([])).toBe('custom-1');
    expect(mod.nextCustomSetId([{ id: 'custom-1' }, { id: 'custom-3' }])).toBe('custom-2');
  });

  it('sweeps orphaned blobs no set references', async () => {
    const first = await loadModule();
    await first.addCustomCardSet({ green: new Blob(['g'], { type: 'image/jpeg' }) });
    // Simulate a crash between the blob write and its metadata write.
    localStorage.removeItem(KEY);

    const second = await loadModule();
    await second.initCardImages();

    // The orphan must not resurface once the id is reused.
    const id = await second.addCustomCardSet({ red: new Blob(['r'], { type: 'image/jpeg' }) });
    expect(id).toBe('custom-1');
    const third = await loadModule();
    await third.initCardImages();
    expect(third.getCustomCardImage('custom-1', 'red')).toMatch(/^blob:/);
    expect(third.getCustomCardImage('custom-1', 'green')).toBeNull();
  });
});

describe('migration from legacy localStorage formats', () => {
  it('migrates v1 per-color overrides into one selected custom set', async () => {
    localStorage.setItem(KEY, JSON.stringify({ green: GREEN_DATA_URL, red: RED_DATA_URL, purple: GREEN_DATA_URL, yellow: 42 }));
    const mod = await loadModule();

    // Legacy data displays synchronously, before init ever runs.
    expect(mod.resolveCardImage('green')).toEqual({ url: GREEN_DATA_URL });

    await mod.initCardImages();
    const stored = JSON.parse(localStorage.getItem(KEY));
    expect(stored).toEqual({
      version: 3,
      selectedSetId: 'custom-1',
      customSets: [{ id: 'custom-1', colors: ['green', 'red'] }],
    });
    // This session keeps serving the data URLs it already handed out.
    expect(mod.resolveCardImage('green')).toEqual({ url: GREEN_DATA_URL });

    // The next session serves the same images from IndexedDB.
    const reloaded = await loadModule();
    await reloaded.initCardImages();
    expect(reloaded.resolveCardImage('green')).toEqual({ url: expect.stringMatching(/^blob:/) });
    expect(reloaded.resolveCardImage('red')).toEqual({ url: expect.stringMatching(/^blob:/) });
  });

  it('migrates v2 sets with inline images', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        selectedSetId: 'custom-2',
        customSets: [
          { id: 'custom-1', images: { green: GREEN_DATA_URL } },
          { id: 'custom-2', images: { red: RED_DATA_URL, yellow: 'https://example.com/x.png' } },
        ],
      })
    );
    const mod = await loadModule();
    expect(mod.resolveCardImage('red')).toEqual({ url: RED_DATA_URL });

    await mod.initCardImages();
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual({
      version: 3,
      selectedSetId: 'custom-2',
      customSets: [
        { id: 'custom-1', colors: ['green'] },
        { id: 'custom-2', colors: ['red'] },
      ],
    });

    const reloaded = await loadModule();
    await reloaded.initCardImages();
    expect(reloaded.getCustomCardImage('custom-1', 'green')).toMatch(/^blob:/);
    expect(reloaded.getCustomCardImage('custom-2', 'red')).toMatch(/^blob:/);
  });
});

describe('resolveCardImage fallbacks', () => {
  it('resolves built-in sets to their files, unknown colors to blue', async () => {
    const mod = await loadModule();
    mod.selectCardSet('modern');
    expect(mod.resolveCardImage('green')).toEqual({ file: 'timer-green-modern.png' });
    expect(mod.resolveCardImage('chartreuse')).toEqual({ file: 'timer-blue-modern.png' });
    mod.selectCardSet('classic');
    expect(mod.resolveCardImage('chartreuse')).toEqual({ file: 'timer-blue-background.png' });
  });
});

describe('without IndexedDB', () => {
  it('still serves legacy inline images, and refuses new uploads gracefully', async () => {
    delete globalThis.indexedDB;
    localStorage.setItem(KEY, JSON.stringify({ green: GREEN_DATA_URL }));
    const mod = await loadModule();
    await mod.initCardImages();
    // No migration happened: the legacy payload stays where it works.
    expect(mod.resolveCardImage('green')).toEqual({ url: GREEN_DATA_URL });
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual({ green: GREEN_DATA_URL });
    expect(await mod.addCustomCardSet({ red: new Blob(['r'], { type: 'image/jpeg' }) })).toBeNull();
  });
});

// Owner, 2026-12-09: custom card sets are Pro. Locked is not deleted.
describe('custom sets are Pro once Pro is on sale', () => {
  // The flag and plan stores the reloaded module reads (same module graph).
  async function loadWithPlan({ pro = true, plan = 'free' } = {}) {
    const mod = await loadModule();
    const { setFlags } = await import('../flags.js');
    const { setEntitlement } = await import('../entitlement.js');
    setFlags({ pro });
    setEntitlement({ plan, entitled: plan === 'pro' });
    return mod;
  }

  async function seedCustomSet() {
    const mod = await loadModule();
    const id = await mod.addCustomCardSet({ green: new Blob(['g'], { type: 'image/jpeg' }) });
    expect(id).toBe('custom-1');
  }

  it('locks a free plan only while pro is released and both answers are in', async () => {
    const mod = await loadModule();
    expect(mod.customCardSetsLocked()).toBe(false); // nothing known yet
    const { setFlags } = await import('../flags.js');
    const { setEntitlement } = await import('../entitlement.js');
    setFlags({ pro: true });
    expect(mod.customCardSetsLocked()).toBe(false); // plan not known yet
    setEntitlement({ plan: 'free' });
    expect(mod.customCardSetsLocked()).toBe(true);
    setFlags({ pro: false });
    expect(mod.customCardSetsLocked()).toBe(false); // pro dark: free, as always
    setFlags({ pro: true });
    setEntitlement({ plan: 'pro', entitled: true });
    expect(mod.customCardSetsLocked()).toBe(false);
  });

  it('shows Classic for a free plan, keeps the set and the choice, and brings them back with Pro', async () => {
    await seedCustomSet();
    const mod = await loadWithPlan({ plan: 'free' });
    await mod.initCardImages();
    expect(mod.activeCardSetId()).toBe('classic');
    expect(mod.resolveCardImage('green')).toEqual({ file: 'timer-green-background.png' });
    // Nothing deleted, nothing re-picked.
    expect(mod.getCardImageSettings()).toEqual({
      selectedSetId: 'custom-1',
      customSets: [{ id: 'custom-1', colors: ['green'] }],
    });
    expect(mod.getCustomCardImage('custom-1', 'green')).toMatch(/^blob:/);

    const { setEntitlement } = await import('../entitlement.js');
    setEntitlement({ plan: 'pro', entitled: true });
    expect(mod.activeCardSetId()).toBe('custom-1');
    expect(mod.resolveCardImage('green')).toEqual({ url: expect.stringMatching(/^blob:/) });
  });

  it('refuses choosing or making a custom set while locked, but not a built-in set or a delete', async () => {
    await seedCustomSet();
    const mod = await loadWithPlan({ plan: 'free' });
    await mod.initCardImages();
    expect(mod.selectCardSet('custom-1')).toBe(false);
    expect(await mod.addCustomCardSet({ red: new Blob(['r'], { type: 'image/jpeg' }) })).toBeNull();
    expect(mod.getCardImageSettings().customSets).toHaveLength(1);
    expect(mod.selectCardSet('modern')).toBe(true);
    expect(mod.activeCardSetId()).toBe('modern');
    expect(await mod.deleteCustomCardSet('custom-1')).toBe(true);
    expect(mod.getCardImageSettings().customSets).toEqual([]);
  });

  it('leaves custom sets free while pro is dark', async () => {
    await seedCustomSet();
    const mod = await loadWithPlan({ pro: false, plan: 'free' });
    await mod.initCardImages();
    expect(mod.activeCardSetId()).toBe('custom-1');
    expect(mod.selectCardSet('custom-1')).toBe(true);
  });

  it('holds a custom card as Classic at load until the plan is known, then shows it for Pro', async () => {
    await seedCustomSet();
    const mod = await loadModule({ hold: true });
    await mod.initCardImages();
    expect(mod.customCardSetsPending()).toBe(true);
    expect(mod.customCardSetsLocked()).toBe(false); // the picker shows no lock meanwhile
    expect(mod.activeCardSetId()).toBe('classic');
    const { setFlags } = await import('../flags.js');
    const { setEntitlement } = await import('../entitlement.js');
    setFlags({ pro: true });
    expect(mod.activeCardSetId()).toBe('classic'); // plan still unknown
    setEntitlement({ plan: 'pro', entitled: true });
    expect(mod.customCardSetsPending()).toBe(false);
    expect(mod.activeCardSetId()).toBe('custom-1');
  });

  it('never shows a free device its locked set, not even the first card', async () => {
    await seedCustomSet();
    const mod = await loadModule({ hold: true });
    await mod.initCardImages();
    expect(mod.activeCardSetId()).toBe('classic'); // held
    const { setFlags } = await import('../flags.js');
    const { setEntitlement } = await import('../entitlement.js');
    setFlags({ pro: true });
    setEntitlement({ plan: 'free' });
    expect(mod.customCardSetsPending()).toBe(false);
    expect(mod.activeCardSetId()).toBe('classic'); // locked
  });

  it('does not hold while pro is dark: the set shows as soon as the flags are in', async () => {
    await seedCustomSet();
    const mod = await loadModule({ hold: true });
    await mod.initCardImages();
    const { setFlags } = await import('../flags.js');
    setFlags({ pro: false });
    expect(mod.customCardSetsPending()).toBe(false);
    expect(mod.activeCardSetId()).toBe('custom-1');
  });

  it('stops holding after CUSTOM_CARD_HOLD_MS with no answer (offline)', async () => {
    await seedCustomSet();
    const mod = await loadModule({ hold: true });
    await mod.initCardImages();
    mod.resetCustomCardHoldForTests(1000);
    expect(mod.customCardSetsPending(1000 + mod.CUSTOM_CARD_HOLD_MS - 1)).toBe(true);
    expect(mod.customCardSetsPending(1000 + mod.CUSTOM_CARD_HOLD_MS)).toBe(false);
    mod.resetCustomCardHoldForTests(0);
    expect(mod.activeCardSetId()).toBe('custom-1');
  });

  it('keeps the own background free', async () => {
    const mod = await loadWithPlan({ plan: 'free' });
    expect(await mod.saveOwnBackground(new Blob(['me'], { type: 'image/jpeg' }))).toBeTruthy();
    expect(mod.hasOwnBackground()).toBe(true);
  });
});
