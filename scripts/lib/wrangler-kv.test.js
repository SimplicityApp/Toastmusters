import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rootOrigin, wranglerCommand, wranglerKv } from './wrangler-kv.mjs';

const NPX = { cmd: 'npx', prefix: ['wrangler'], options: {} };

const wranglerConfig = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wrangler.jsonc');

/** A process stand-in that records each wrangler call and what its file held. */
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
    await wranglerKv({ env: 'production', run, command: NPX }).listKeys('contact:zoom:');
    await wranglerKv({ env: 'dev', run, command: NPX }).listKeys('contact:zoom:');

    expect(calls[0].cmd).toBe('npx');
    expect(calls[0].args).toEqual(['wrangler', 'kv', 'key', 'list', '--prefix', 'contact:zoom:', '--binding', 'PROFILES', '--remote']);
    expect(calls[1].args.slice(-2)).toEqual(['--env', 'dev']);
    expect(() => wranglerKv({ env: 'staging', run })).toThrow(/Unknown environment/);
  });

  it('lists key names', async () => {
    const { run } = fakeWrangler(() => JSON.stringify([{ name: 'contact:zoom:a' }, { name: 'contact:zoom:b' }]));
    expect(await wranglerKv({ env: 'dev', run, command: NPX }).listKeys('contact:zoom:')).toEqual(['contact:zoom:a', 'contact:zoom:b']);
  });

  it('reads values 100 keys at a time, a missing key as null, and deletes its temporary file', async () => {
    const keys = Array.from({ length: 150 }, (_, i) => `contact:zoom:u${i}`);
    const { run, calls } = fakeWrangler((args, file) =>
      // The shape `kv bulk get --remote` prints: each value as a plain string, null when missing.
      JSON.stringify(Object.fromEntries(file.map((k) => [k, k === 'contact:zoom:u7' ? null : `v-${k}`])))
    );
    const values = await wranglerKv({ env: 'dev', run, command: NPX }).getMany(keys);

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
    const values = await wranglerKv({ env: 'dev', run, command: NPX }).getMany(['contact:zoom:a', 'contact:zoom:b', 'contact:zoom:c']);
    expect(values.get('contact:zoom:a')).toBe('{"email":"a@example.com"}');
    expect(values.get('contact:zoom:b')).toBeNull();
    expect(values.get('contact:zoom:c')).toBeNull();
  });

  it('writes key and value pairs with bulk put', async () => {
    const { run, calls } = fakeWrangler(() => '');
    await wranglerKv({ env: 'production', run, command: NPX }).putMany([{ key: 'maillog:zoom:u1', value: '{"c":{}}' }]);
    expect(calls[0].args.slice(1, 4)).toEqual(['kv', 'bulk', 'put']);
    expect(calls[0].file).toEqual([{ key: 'maillog:zoom:u1', value: '{"c":{}}' }]);
  });

  // #244 AC-2: a backup needs each key's expiry and metadata, which only `kv key list` returns.
  it('lists keys with their expiry and metadata, every key when no prefix is given', async () => {
    const listed = [
      { name: 'meeting:c1:m1', metadata: { speeches: 3, overtime: 1, title: 'Weekly' } },
      { name: 'move:zoom:u1', expiration: 1893456000 },
      { name: 'club:c1' },
    ];
    const { run, calls } = fakeWrangler(() => JSON.stringify(listed));
    const kv = wranglerKv({ env: 'dev', run, command: NPX });

    expect(await kv.listEntries()).toEqual(listed);
    expect(calls[0].args.slice(1, 4)).toEqual(['kv', 'key', 'list']);
    expect(calls[0].args).not.toContain('--prefix');

    await kv.listEntries('club:');
    expect(calls[1].args).toEqual(['wrangler', 'kv', 'key', 'list', '--prefix', 'club:', '--binding', 'PROFILES', '--remote', '--env', 'dev']);
  });

  // #244 AC-6: restore writes a key back with the expiry and metadata it had.
  it('writes expiry and metadata with bulk put when an entry has them, and leaves them out when it does not', async () => {
    const { run, calls } = fakeWrangler(() => '');
    await wranglerKv({ env: 'dev', run, command: NPX }).putMany([
      { key: 'meeting:c1:m1', value: '{}', metadata: { speeches: 3 } },
      { key: 'move:zoom:u1', value: '{"a":1}', expiration: 1893456000 },
      { key: 'club:c1', value: '{"name":"x"}', expiration: null, metadata: null },
    ]);
    expect(calls[0].file).toEqual([
      { key: 'meeting:c1:m1', value: '{}', metadata: { speeches: 3 } },
      { key: 'move:zoom:u1', value: '{"a":1}', expiration: 1893456000 },
      { key: 'club:c1', value: '{"name":"x"}' },
    ]);
  });

  it('fails loudly when wrangler does, rather than reading an empty list as "no contacts"', async () => {
    const run = vi.fn(() => ({ status: 1, stdout: '', stderr: 'Not logged in' }));
    await expect(wranglerKv({ env: 'dev', run, command: NPX }).listKeys('contact:zoom:')).rejects.toThrow(/Not logged in/);
  });
});

describe('rootOrigin', () => {
  it("takes each environment's main site from wrangler.jsonc, where the Worker that checks the links runs", () => {
    expect(rootOrigin('production', wranglerConfig)).toBe('https://www.toastmusters.com');
    expect(rootOrigin('dev', wranglerConfig)).toBe('https://www.timer-dev.toastmusters.com');
  });
});

describe('starting wrangler', () => {
  it("uses the repository's own wrangler under this node, and npx only without it", () => {
    const local = wranglerCommand();
    expect(local.cmd).toBe(process.execPath);
    expect(local.prefix[0]).toMatch(/node_modules[\\/]wrangler[\\/]bin[\\/]wrangler\.js$/);
    expect(wranglerCommand('/nowhere/wrangler.js')).toMatchObject({ cmd: 'npx', prefix: ['wrangler'] });
  });

  it('reads the chunks of a large bulk get side by side, at most four at once', async () => {
    let inFlight = 0;
    let most = 0;
    const run = vi.fn(async (cmd, args) => {
      const file = JSON.parse(readFileSync(args.find((a) => a.endsWith('batch.json')), 'utf8'));
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { status: 0, stdout: JSON.stringify(Object.fromEntries(file.map((k) => [k, `v-${k}`]))), stderr: '' };
    });
    const keys = Array.from({ length: 650 }, (_, i) => `contact:zoom:u${i}`);
    const values = await wranglerKv({ env: 'production', run, command: NPX }).getMany(keys);
    expect(run).toHaveBeenCalledTimes(7);
    expect(most).toBe(4);
    expect(values.get('contact:zoom:u649')).toBe('v-contact:zoom:u649');
  });

  it('says which call failed, with the end of what wrangler printed', async () => {
    const run = async () => ({ status: 1, stdout: '', stderr: 'Not logged in.' });
    await expect(wranglerKv({ env: 'dev', run, command: NPX }).listKeys('contact:zoom:')).rejects.toThrow(/wrangler kv key list failed \(1\): Not logged in\./);
  });
});
