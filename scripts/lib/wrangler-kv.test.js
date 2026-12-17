import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rootOrigin, wranglerKv } from './wrangler-kv.mjs';

const wranglerConfig = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wrangler.jsonc');

/** A spawnSync stand-in that records each wrangler call and what its file held. */
function fakeWrangler(answer) {
  const calls = [];
  const run = vi.fn((cmd, args) => {
    const fileArg = args.find((a) => a.endsWith('batch.json'));
    const file = fileArg ? JSON.parse(readFileSync(fileArg, 'utf8')) : undefined;
    calls.push({ cmd, args, file, fileArg });
    return { status: 0, stdout: answer(args, file), stderr: '' };
  });
  return { run, calls };
}

describe('wranglerKv', () => {
  it('always reads the remote PROFILES namespace, with --env dev only for dev', async () => {
    const { run, calls } = fakeWrangler(() => '[]');
    await wranglerKv({ env: 'production', run }).listKeys('contact:zoom:');
    await wranglerKv({ env: 'dev', run }).listKeys('contact:zoom:');

    expect(calls[0].cmd).toBe('npx');
    expect(calls[0].args).toEqual(['wrangler', 'kv', 'key', 'list', '--prefix', 'contact:zoom:', '--binding', 'PROFILES', '--remote']);
    expect(calls[1].args.slice(-2)).toEqual(['--env', 'dev']);
    expect(() => wranglerKv({ env: 'staging', run })).toThrow(/Unknown environment/);
  });

  it('lists key names', async () => {
    const { run } = fakeWrangler(() => JSON.stringify([{ name: 'contact:zoom:a' }, { name: 'contact:zoom:b' }]));
    expect(await wranglerKv({ env: 'dev', run }).listKeys('contact:zoom:')).toEqual(['contact:zoom:a', 'contact:zoom:b']);
  });

  it('reads values 100 keys at a time, a missing key as null, and deletes its temporary file', async () => {
    const keys = Array.from({ length: 150 }, (_, i) => `contact:zoom:u${i}`);
    const { run, calls } = fakeWrangler((args, file) =>
      // The shape `kv bulk get --remote` prints: each value as a plain string, null when missing.
      JSON.stringify(Object.fromEntries(file.map((k) => [k, k === 'contact:zoom:u7' ? null : `v-${k}`])))
    );
    const values = await wranglerKv({ env: 'dev', run }).getMany(keys);

    expect(calls.map((c) => c.args.slice(1, 4))).toEqual([
      ['kv', 'bulk', 'get'],
      ['kv', 'bulk', 'get'],
    ]);
    expect(calls.map((c) => c.file.length)).toEqual([100, 50]);
    expect(values.get('contact:zoom:u0')).toBe('v-contact:zoom:u0');
    expect(values.get('contact:zoom:u7')).toBeNull();
    expect(existsSync(calls[0].fileArg)).toBe(false);
  });

  it('also reads values wrapped as { value, metadata }', async () => {
    const { run } = fakeWrangler(() =>
      JSON.stringify({ 'contact:zoom:a': { value: '{"email":"a@example.com"}', metadata: null }, 'contact:zoom:b': { value: null } })
    );
    const values = await wranglerKv({ env: 'dev', run }).getMany(['contact:zoom:a', 'contact:zoom:b', 'contact:zoom:c']);
    expect(values.get('contact:zoom:a')).toBe('{"email":"a@example.com"}');
    expect(values.get('contact:zoom:b')).toBeNull();
    expect(values.get('contact:zoom:c')).toBeNull();
  });

  it('writes key and value pairs with bulk put', async () => {
    const { run, calls } = fakeWrangler(() => '');
    await wranglerKv({ env: 'production', run }).putMany([{ key: 'maillog:zoom:u1', value: '{"c":{}}' }]);
    expect(calls[0].args.slice(1, 4)).toEqual(['kv', 'bulk', 'put']);
    expect(calls[0].file).toEqual([{ key: 'maillog:zoom:u1', value: '{"c":{}}' }]);
  });

  it('fails loudly when wrangler does, rather than reading an empty list as "no contacts"', async () => {
    const run = vi.fn(() => ({ status: 1, stdout: '', stderr: 'Not logged in' }));
    await expect(wranglerKv({ env: 'dev', run }).listKeys('contact:zoom:')).rejects.toThrow(/Not logged in/);
  });
});

describe('rootOrigin', () => {
  it("takes each environment's main site from wrangler.jsonc, where the Worker that checks the links runs", () => {
    expect(rootOrigin('production', wranglerConfig)).toBe('https://www.toastmusters.com');
    expect(rootOrigin('dev', wranglerConfig)).toBe('https://www.timer-dev.toastmusters.com');
  });
});
