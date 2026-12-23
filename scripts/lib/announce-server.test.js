import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnnounceApp } from './announce-server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, '..', 'announce-ui.html'), 'utf8');
const TOKEN = 'test-token-123';
const NOW = Date.parse('2026-12-17T12:00:00Z');

const campaign = {
  id: 'launch',
  from: 'Toastmusters Timer <hello@updates.example.com>',
  subject: 'News',
  paragraphs: ['Hello there.'],
  sender: { name: 'Toastmusters Timer', contactEmail: 'owner@example.com' },
};

/** The three calls of scripts/lib/wrangler-kv.mjs, in memory. */
function memoryStore(seed = {}) {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    listKeys: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)).sort(),
    getMany: async (keys) => new Map(keys.map((k) => [k, data.get(k) ?? null])),
    putMany: async (entries) => {
      for (const { key, value } of entries) data.set(key, value);
    },
  };
}

const contacts = {
  'contact:zoom:u1': { email: 'one@example.com', firstName: 'One', updatedAt: 1 },
  'contact:zoom:u2': { email: 'two@example.com', firstName: null, updatedAt: 1 },
  'contact:zoom:u3': { email: 'three@example.com', firstName: null, updatedAt: 1 },
  'optin:zoom:u1': { optedInAt: 1 },
  'optin:zoom:u2': { optedInAt: 1 },
  'optout:zoom:u3': { optedOutAt: 1 },
};

let dir;
let server;
let base;
let store;
let provider;
let linkStatus;
let posthogBatches;

async function start(overrides = {}) {
  const app = createAnnounceApp({
    env: 'production',
    origin: 'https://www.toastmusters.com',
    store,
    campaignsDir: dir,
    page,
    providerFor: () => provider,
    token: TOKEN,
    fetchImpl: async (url, init) => {
      if (String(url).includes('posthog')) {
        posthogBatches.push(JSON.parse(init.body));
        return new Response('{}');
      }
      return new Response('', { status: linkStatus });
    },
    now: () => NOW,
    sleep: async () => {},
    ...overrides,
  });
  server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}

const call = (method, path, body, headers = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: { 'X-Announce-Token': TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
const json = async (...args) => {
  const response = await call(...args);
  return { status: response.status, body: await response.json() };
};

/** A request with a Host header of our choosing, which fetch won't send. */
function rawGet(path, host) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${path}`, { headers: { host, 'X-Announce-Token': TOKEN } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

const keys = { postalAddress: '1 Main St, Montreal QC', signingKey: 'k'.repeat(32), apiKey: 're_test' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'announce-ui-'));
  writeFileSync(join(dir, 'launch.json'), JSON.stringify(campaign));
  store = memoryStore(contacts);
  provider = {
    sendBatch: vi.fn(async (messages) => ({ ok: true, ids: messages.map((m) => `id-${m.to}`) })),
    cancelEmail: vi.fn(async () => ({ ok: true })),
  };
  linkStatus = 200;
  posthogBatches = [];
});

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('who can use it', () => {
  it('serves the page with a fresh script nonce and a strict content policy', async () => {
    await start();
    const response = await fetch(`${base}/`);
    const html = await response.text();
    const csp = response.headers.get('content-security-policy');
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(response.status).toBe(200);
    expect(nonce).toBeTruthy();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).not.toContain('__NONCE__');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('refuses the API without the token', async () => {
    await start();
    expect((await call('GET', '/api/state', undefined, { 'X-Announce-Token': 'wrong' })).status).toBe(403);
    expect((await fetch(`${base}/api/state`)).status).toBe(403);
  });

  it('refuses a request addressed to another host name (DNS rebinding)', async () => {
    await start();
    expect(await rawGet('/api/state', 'attacker.example:80')).toBe(403);
    expect(await rawGet('/api/state', `localhost:${server.address().port}`)).toBe(200);
  });

  it('takes writes only as JSON', async () => {
    await start();
    const response = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'X-Announce-Token': TOKEN, 'Content-Type': 'text/plain' },
      body: '{"apiKey":"x"}',
    });
    expect(response.status).toBe(415);
  });

  it('never sends a key back, only whether it is set', async () => {
    await start({ settings: { apiKey: 're_secret', signingKey: 'sign-secret' } });
    const { body } = await json('GET', '/api/state');
    expect(body).toMatchObject({ env: 'production', campaigns: ['launch.json'], settings: { hasApiKey: true, hasSigningKey: true } });
    expect(JSON.stringify(body)).not.toMatch(/re_secret|sign-secret/);
    const after = await json('POST', '/api/settings', { apiKey: '', postalAddress: ' 1 Main St ' });
    expect(after.body.settings).toEqual({ postalAddress: '1 Main St', hasApiKey: false, hasSigningKey: true, hasPosthogKey: false });
  });
});

describe('the campaign file', () => {
  it('loads and saves a campaign, and refuses a path outside the folder', async () => {
    await start();
    expect((await json('GET', '/api/campaign?file=launch.json')).body).toMatchObject({ file: 'launch.json', campaign, problems: [] });
    const edited = { ...campaign, subject: 'New subject' };
    expect((await json('PUT', '/api/campaign?file=launch.json', { campaign: edited })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, 'launch.json'), 'utf8')).subject).toBe('New subject');
    expect((await json('GET', '/api/campaign?file=..%2Fsecrets.json')).status).toBe(400);
    expect((await json('PUT', '/api/campaign?file=..%2Fx.json', { campaign })).status).toBe(400);
  });

  it('creates a copy, but never over an existing file', async () => {
    await start();
    const created = await json('PUT', '/api/campaign?file=copy.json', { campaign: { ...campaign, id: 'copy' }, create: true });
    expect(created.body.campaigns).toEqual(['copy.json', 'launch.json']);
    expect((await json('PUT', '/api/campaign?file=launch.json', { campaign, create: true })).status).toBe(409);
  });

  it('previews the email as a made-up recipient, or lists what is missing', async () => {
    await start();
    const { body } = await json('POST', '/api/preview', { campaign });
    expect(body.problems).toEqual([]);
    expect(body.message.to).toBe('someone@example.com');
    expect(body.message.text).toContain('Hi Alex,');
    const broken = await json('POST', '/api/preview', { campaign: { ...campaign, subject: '' } });
    expect(broken.body).toMatchObject({ message: null, problems: [expect.stringMatching(/subject/)] });
  });
});

describe('sending', () => {
  it('counts who the saved campaign reaches', async () => {
    await start();
    const { body } = await json('POST', '/api/audience', { file: 'launch.json' });
    expect(body).toMatchObject({ thisRun: 2, batches: 1, counts: { contacts: 3, optedOut: 1, recipients: 2 }, scheduled: { pending: 0 } });
    // What a send would refuse is listed up front.
    expect(body.blockers).toHaveLength(3);
  });

  it('lists every contact with its full address, and reuses a recent read unless asked for a fresh one', async () => {
    await start();
    const listKeys = vi.spyOn(store, 'listKeys');
    const first = await json('POST', '/api/audience', { file: 'launch.json' });
    expect(first.body.contacts.map((c) => [c.email, c.status])).toEqual([
      ['one@example.com', 'recipient'],
      ['three@example.com', 'opted-out'],
      ['two@example.com', 'recipient'],
    ]);
    expect(first.body.readAt).toBe(NOW);
    const reads = listKeys.mock.calls.length;
    await json('POST', '/api/audience', { file: 'launch.json' });
    expect(listKeys.mock.calls.length).toBe(reads);
    await json('POST', '/api/audience', { file: 'launch.json', fresh: true });
    expect(listKeys.mock.calls.length).toBe(reads * 2);
  });

  it('reads the contacts again for a send, even with a recent read', async () => {
    await start({ settings: keys });
    await json('POST', '/api/audience', { file: 'launch.json' });
    store.data.set('optout:zoom:u2', JSON.stringify({ optedOutAt: 2 }));
    const { body } = await json('POST', '/api/send', { file: 'launch.json', expectCount: 1 });
    expect(body.summary.sent).toBe(1);
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.to)).toEqual(['one@example.com']);
  });

  it('leaves out who had another campaign lately, for the days the campaign says', async () => {
    store.data.set('maillog:zoom:u2', JSON.stringify({ older: { at: NOW - 13 * 86_400_000, to: 'two@example.com', id: 'x' } }));
    await start({ settings: keys });
    const byDefault = await json('POST', '/api/audience', { file: 'launch.json' });
    expect(byDefault.body.counts).toMatchObject({ tooSoon: 1, recipients: 1 });
    expect(byDefault.body.contacts.find((c) => c.uid === 'u2').status).toBe('too-soon');
    expect((await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 })).status).toBe(409);

    writeFileSync(join(dir, 'launch.json'), JSON.stringify({ ...campaign, minDaysSinceLast: 7 }));
    expect((await json('POST', '/api/audience', { file: 'launch.json' })).body.counts).toMatchObject({ tooSoon: 0, recipients: 2 });
  });

  it('sends a segment to its list only, to nobody without the list, and can still call it back', async () => {
    vi.stubEnv('ANNOUNCE_SEGMENTS_DIR', dir);
    writeFileSync(join(dir, 'launch.json'), JSON.stringify({ ...campaign, segment: 'early' }));
    await start({ settings: keys });
    const missing = await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 });
    expect(missing).toMatchObject({ status: 500, body: { message: expect.stringContaining('The segment "early" has no list') } });
    expect(provider.sendBatch).not.toHaveBeenCalled();

    writeFileSync(join(dir, 'early.txt'), 'zoom:u2\n');
    expect((await json('POST', '/api/audience', { file: 'launch.json' })).body.counts).toMatchObject({ notInSegment: 1, recipients: 1 });
    await json('POST', '/api/send', { file: 'launch.json', at: '2027-01-05T14:00:00.000Z', expectCount: 1 });
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.to)).toEqual(['two@example.com']);

    rmSync(join(dir, 'early.txt'));
    expect((await json('POST', '/api/scheduled', { file: 'launch.json' })).body).toEqual({ pending: 1, past: 0, times: ['2027-01-05T14:00:00.000Z'] });
    expect((await json('POST', '/api/cancel', { file: 'launch.json', expectCount: 1 })).body.summary).toMatchObject({ cancelled: 1 });
    vi.unstubAllEnvs();
  });

  it('refuses to send without the keys and the mailing address, naming each', async () => {
    await start();
    const { status, body } = await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 });
    expect(status).toBe(422);
    expect(body.blockers.join(' ')).toMatch(/ANNOUNCE_POSTAL_ADDRESS.*UNSUBSCRIBE_SIGNING_KEY.*RESEND_API_KEY/s);
    expect(provider.sendBatch).not.toHaveBeenCalled();
  });

  it("refuses when the deployed Worker doesn't accept the signing key", async () => {
    await start({ settings: keys });
    linkStatus = 400;
    const { status, body } = await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 });
    expect(status).toBe(422);
    expect(body.blockers[0]).toMatch(/differs from its secret/);
  });

  it('refuses a draft', async () => {
    writeFileSync(join(dir, 'launch.json'), JSON.stringify({ ...campaign, draft: true }));
    await start({ settings: keys });
    const { status, body } = await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 });
    expect(status).toBe(422);
    expect(body.blockers[0]).toMatch(/draft/);
  });

  it('sends only when the typed count matches who it would reach', async () => {
    await start({ settings: keys });
    const wrong = await json('POST', '/api/send', { file: 'launch.json', expectCount: '3' });
    expect(wrong).toMatchObject({ status: 409, body: { count: 2 } });
    expect(provider.sendBatch).not.toHaveBeenCalled();

    const sent = await json('POST', '/api/send', { file: 'launch.json', expectCount: '2' });
    expect(sent.status).toBe(200);
    expect(sent.body.summary).toMatchObject({ sent: 2, batches: 1, stopped: null });
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.to)).toEqual(['one@example.com', 'two@example.com']);
    expect(JSON.parse(store.data.get('maillog:zoom:u1')).launch).toMatchObject({ to: 'one@example.com', id: 'id-one@example.com' });

    // Sent once: the same campaign now reaches nobody.
    expect((await json('POST', '/api/send', { file: 'launch.json', expectCount: '0' })).status).toBe(400);
  });

  it('sends what is saved on disk, not anything sent along with the request', async () => {
    await start({ settings: keys });
    await json('POST', '/api/send', { file: 'launch.json', expectCount: 2, campaign: { ...campaign, subject: 'Injected' } });
    expect(provider.sendBatch.mock.calls[0][0][0].subject).toBe('News');
  });

  it('sends a test to one contact by address', async () => {
    await start({ settings: keys });
    const audience = await json('POST', '/api/audience', { file: 'launch.json', only: 'two@example.com' });
    expect(audience.body).toMatchObject({ thisRun: 1, selected: [{ uid: 'u2', email: 't***@example.com' }] });
    await json('POST', '/api/send', { file: 'launch.json', only: 'two@example.com', expectCount: 1 });
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.to)).toEqual(['two@example.com']);
  });

  it('schedules with a time, and refuses a time without its zone', async () => {
    await start({ settings: keys });
    expect((await json('POST', '/api/send', { file: 'launch.json', at: '2027-01-05T14:00', expectCount: 2 })).status).toBe(400);
    const { body } = await json('POST', '/api/send', { file: 'launch.json', at: '2027-01-05T14:00:00.000Z', expectCount: 2 });
    expect(body.scheduledAt).toBe('2027-01-05T14:00:00.000Z');
    expect(provider.sendBatch.mock.calls[0][0][0].scheduledAt).toBe('2027-01-05T14:00:00.000Z');

    const audience = await json('POST', '/api/audience', { file: 'launch.json' });
    expect(audience.body.scheduled).toEqual({ pending: 2, past: 0, times: ['2027-01-05T14:00:00.000Z'] });
  });

  it('cancels what is scheduled once the count is typed, so it can be scheduled again', async () => {
    await start({ settings: keys });
    await json('POST', '/api/send', { file: 'launch.json', at: '2027-01-05T14:00:00.000Z', expectCount: 2 });
    expect((await json('POST', '/api/cancel', { file: 'launch.json', expectCount: 1 })).status).toBe(409);
    const { body } = await json('POST', '/api/cancel', { file: 'launch.json', expectCount: 2 });
    expect(body.summary).toMatchObject({ cancelled: 2, failed: [] });
    expect(provider.cancelEmail.mock.calls.map(([id]) => id)).toEqual(['id-one@example.com', 'id-two@example.com']);
    expect((await json('POST', '/api/audience', { file: 'launch.json' })).body.thisRun).toBe(2);
  });

  it('counts each email sent and cancelled in PostHog when it has the key, without addresses', async () => {
    await start({ settings: { ...keys, posthogKey: 'phc_test' } });
    await json('POST', '/api/send', { file: 'launch.json', at: '2027-01-05T14:00:00.000Z', expectCount: 2 });
    await json('POST', '/api/cancel', { file: 'launch.json', expectCount: 2 });

    expect(posthogBatches.map((b) => b.batch.map((e) => [e.event, e.properties.distinct_id]))).toEqual([
      [['announcement_email_sent', 'zoom:u1'], ['announcement_email_sent', 'zoom:u2']],
      [['announcement_email_cancelled', 'zoom:u1'], ['announcement_email_cancelled', 'zoom:u2']],
    ]);
    expect(posthogBatches[0].batch[0].properties).toMatchObject({
      campaign: 'launch', scheduled: true, scheduled_for: '2027-01-05T14:00:00.000Z', test: false, environment: 'production', $host: 'www.toastmusters.com',
    });
    expect(JSON.stringify(posthogBatches)).not.toContain('@example.com');
  });

  it('marks a test send, records nothing without the key, and links unsubscribes to the campaign', async () => {
    await start({ settings: { ...keys, posthogKey: 'phc_test' } });
    await json('POST', '/api/send', { file: 'launch.json', only: 'u1', expectCount: 1 });
    expect(posthogBatches[0].batch[0].properties.test).toBe(true);
    expect(provider.sendBatch.mock.calls[0][0][0].headers['List-Unsubscribe']).toMatch(/[?&]c=launch>$/);

    await json('POST', '/api/settings', { posthogKey: '' });
    await json('POST', '/api/send', { file: 'launch.json', only: 'u2', expectCount: 1 });
    expect(posthogBatches).toHaveLength(1);
  });

  it('runs one send at a time', async () => {
    await start({ settings: keys });
    let release;
    provider.sendBatch = vi.fn(
      (messages) => new Promise((resolve) => (release = () => resolve({ ok: true, ids: messages.map(() => 'x') })))
    );
    const first = json('POST', '/api/send', { file: 'launch.json', expectCount: 2 });
    await vi.waitFor(() => expect(provider.sendBatch).toHaveBeenCalled());
    expect((await json('POST', '/api/send', { file: 'launch.json', expectCount: 2 })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});

describe('the campaigns folder', () => {
  it('lists only campaign files', async () => {
    writeFileSync(join(dir, 'notes.txt'), 'x');
    await start();
    expect((await json('GET', '/api/state')).body.campaigns).toEqual(['launch.json']);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });
});
