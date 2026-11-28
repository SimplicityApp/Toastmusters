import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  handleSharedReport,
  renderSharePage,
  isShareToken,
  mintShareToken,
  shareKey,
  shareByMeetingKey,
  shareObjectName,
  shareFullObjectName,
  SHARE_TOKEN_LENGTH,
} from './club-share.js';
import { handleClubMeetings, speechKey, meetingKey } from './club-meetings.js';
import { createClubFromPending, clubMemberKey } from './club-admin.js';
import { mintSessionToken } from './session-token.js';
import { clubKey } from './entitlements.js';
import { seedMember } from './club-membership-helpers.js';
import worker from './index.js';
import { PollRoom } from './poll-room.js';
import { askRoom, ownerHashFor, roomFor } from './polls.js';
import { makeDurableObjectNamespace } from './durable-object-fake.js';

/**
 * A meeting that travels: an image and a link.
 *
 * The two properties this rests on — the device renders both PNGs so the chat
 * preview can never drift from what the timer saw, and the token is minted
 * lazily so a meeting nobody shares has no public address at all.
 */

const SIGNING_KEY = 'test-session-signing-key';
const MEETING = '20260929';
const NOW = Date.UTC(2026, 8, 29, 23, 0);
const ORIGIN = 'https://www.timer.simple-tech.app';

/** KV with per-key metadata, as club-meetings.test.js needs it. */
function makeKv(seed = {}) {
  const store = new Map(
    Object.entries(seed).map(([k, v]) => [k, { value: typeof v === 'string' ? v : JSON.stringify(v), metadata: null }])
  );
  return {
    store,
    get: async (key, type) => {
      const entry = store.get(key);
      if (entry === undefined) return null;
      return type === 'json' ? JSON.parse(entry.value) : entry.value;
    },
    put: async (key, value, options) => {
      store.set(key, { value, metadata: options?.metadata ?? null });
    },
    delete: async (key) => {
      store.delete(key);
    },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, entry]) => ({ name, ...(entry.metadata ? { metadata: entry.metadata } : {}) })),
      list_complete: true,
    }),
  };
}

/** In-memory R2, with the same get/head/put shape as the real bucket. */
function makeBucket() {
  const store = new Map();
  return {
    store,
    get: async (key) =>
      store.has(key)
        ? { body: store.get(key).body, httpMetadata: store.get(key).httpMetadata, httpEtag: `"${key}"` }
        : null,
    head: async (key) => (store.has(key) ? { httpMetadata: store.get(key).httpMetadata } : null),
    put: async (key, body, options) => {
      store.set(key, { body, httpMetadata: options?.httpMetadata });
    },
  };
}

let kv;
let bucket;
let env;

beforeEach(() => {
  kv = makeKv();
  bucket = makeBucket();
  env = {
    PROFILES: kv,
    CARD_ASSETS: bucket,
    SESSION_SIGNING_KEY: SIGNING_KEY,
    ENTITLEMENT_ENFORCE: '1',
    WEB_ORIGIN: ORIGIN,
  };
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Seed a club and put one member account in it, the way a join leaves it. */
async function activated({ name = 'Downtown Speakers' } = {}) {
  const { clubId } = await createClubFromPending(env, { clubName: name, uid: 'buyer-uid' }, { code: 'DTSP7K2QM9' });
  await seedMember(env, clubId, 'member-uid');
  return { clubId, uid: 'member-uid' };
}

const session = (uid) => (uid ? { authorization: `Bearer ${mintSessionToken(uid, SIGNING_KEY)}` } : {});

const route = (path) => `meetings${path}`;

const speech = (over = {}) => ({
  speechId: 's1',
  name: 'Alice',
  role: 'Standard Speech',
  duration: '5:50',
  color: 'green',
  comments: '',
  disqualified: false,
  finishedAt: 1_000,
  ...over,
});

const appendReq = (uid, body) =>
  new Request(`https://x/api/club/meetings/${MEETING}/speeches`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...session(uid) },
    body: JSON.stringify(body),
  });

/** The device's share POST: multipart, because these are image bytes. */
function shareReq(uid, { title, png = 'FULL-PNG-BYTES', previewPng = 'PREVIEW-PNG-BYTES', meetingId = MEETING } = {}) {
  const form = new FormData();
  if (title) form.append('title', title);
  if (png) form.append('png', new Blob([png], { type: 'image/png' }), 'report.png');
  if (previewPng) form.append('previewPng', new Blob([previewPng], { type: 'image/png' }), 'preview.png');
  return new Request(`https://x/api/club/meetings/${meetingId}/share`, {
    method: 'POST',
    headers: session(uid),
    body: form,
  });
}

const share = (uid, options = {}) =>
  handleClubMeetings(shareReq(uid, options), route(`/${options.meetingId ?? MEETING}/share`), env);

/** A meeting with two speeches, one of which ran over. */
async function timedMeeting(uid) {
  await handleClubMeetings(appendReq(uid, speech()), route(`/${MEETING}/speeches`), env);
  await handleClubMeetings(
    appendReq(uid, speech({ speechId: 's2', name: 'Bob', color: 'red', finishedAt: 2_000 })),
    route(`/${MEETING}/speeches`),
    env
  );
}

describe('share tokens', () => {
  it('is sixteen Crockford base32 characters', () => {
    const token = mintShareToken();
    expect(token).toHaveLength(SHARE_TOKEN_LENGTH);
    // I, L, O and U are absent, the same way club codes exclude them: a token
    // read off a screenshot must not turn an O into a 0.
    expect(token).not.toMatch(/[ILOU]/);
    expect(isShareToken(token)).toBe(true);
  });

  it('refuses anything that is not one of ours', () => {
    expect(isShareToken('')).toBe(false);
    expect(isShareToken('short')).toBe(false);
    expect(isShareToken('ILOUILOUILOUILOU')).toBe(false);
    expect(isShareToken('abcdefghjkmnpqrs')).toBe(false);
    expect(isShareToken(`${mintShareToken()}X`)).toBe(false);
  });
});

describe('POST …/share', () => {
  it('compacts the meeting before it publishes it', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);
    expect(kv.store.has(speechKey(clubId, MEETING, 's1'))).toBe(true);

    const res = await share(uid);

    expect(res.status).toBe(200);
    // The page and its preview are built from one key, not from a fan-out a
    // second device might still be adding to.
    expect(kv.store.has(speechKey(clubId, MEETING, 's1'))).toBe(false);
    const header = await kv.get(meetingKey(clubId, MEETING), 'json');
    expect(header.speeches.map((s) => s.name)).toEqual(['Alice', 'Bob']);
  });

  it('answers with the hosted URL and the public OG image', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);

    const body = await (await share(uid)).json();

    expect(isShareToken(body.token)).toBe(true);
    expect(body.url).toBe(`${ORIGIN}/r/${body.token}`);
    // The preview points at the public, immutable club-asset route — the one
    // with no credential, because a crawler has none.
    expect(body.imageUrl).toBe(`/api/club-assets/${clubId}/r-${body.token}.png`);
    expect(body).toMatchObject({ meetingId: MEETING, speeches: 2, overtime: 1 });
  });

  it('stores both pictures: the preview a chat crops and the full report', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);

    const { token } = await (await share(uid)).json();

    expect(bucket.store.has(`club/${clubId}/${shareObjectName(token)}`)).toBe(true);
    expect(bucket.store.has(`club/${clubId}/${shareFullObjectName(token)}`)).toBe(true);
    expect(bucket.store.get(`club/${clubId}/${shareObjectName(token)}`).httpMetadata.contentType).toBe('image/png');
  });

  it('records the title, which is the only moment a meeting ever gets one', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);

    const body = await (await share(uid, { title: 'Humorous Speech Contest' })).json();

    expect(body.title).toBe('Humorous Speech Contest');
    const entry = kv.store.get(meetingKey(clubId, MEETING));
    expect(JSON.parse(entry.value).title).toBe('Humorous Speech Contest');
    // History renders from the metadata, so the title has to land there too.
    expect(entry.metadata.title).toBe('Humorous Speech Contest');
  });

  it('reuses the token when the same meeting is shared again', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);

    const first = await (await share(uid)).json();
    const second = await (await share(uid, { title: 'Corrected title' })).json();

    // A link already sitting in somebody's group chat keeps working after the
    // timer notices a typo and shares again.
    expect(second.token).toBe(first.token);
    expect(await kv.get(shareByMeetingKey(clubId, MEETING))).toBe(first.token);
    expect([...kv.store.keys()].filter((k) => k.startsWith('report-share:'))).toHaveLength(1);
  });

  it('mints nothing for a meeting nobody shares', async () => {
    const { uid } = await activated();
    await timedMeeting(uid);

    expect([...kv.store.keys()].filter((k) => k.startsWith('report-share'))).toHaveLength(0);
  });

  it('404s a meeting that was never timed', async () => {
    const { uid } = await activated();

    const res = await share(uid, { meetingId: '20260101' });

    expect(res.status).toBe(404);
  });

  it('refuses a meetingId that is not one we mint', async () => {
    const { uid } = await activated();
    expect((await share(uid, { meetingId: 'tuesday' })).status).toBe(400);
  });

  it('turns away a request with no session (401) or from an account in no club (403)', async () => {
    await activated();
    expect((await share(null)).status).toBe(401);
    expect((await share('stranger-uid')).status).toBe(403);
  });

  // Removal bites on the very next request.
  it('refuses an account removed from the club', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);
    await kv.delete(clubMemberKey(clubId, uid));

    expect((await share(uid)).status).toBe(403);
  });

  it('refuses a club that has lapsed', async () => {
    const { uid, clubId } = await activated();
    await timedMeeting(uid);
    const club = await kv.get(clubKey(clubId), 'json');
    await kv.put(clubKey(clubId), JSON.stringify({ ...club, status: 'canceled', currentPeriodEnd: NOW - 1 }));

    expect((await share(uid)).status).toBe(402);
  });

  it('refuses anything but a POST', async () => {
    const { uid } = await activated();
    const res = await handleClubMeetings(
      new Request(`https://x/api/club/meetings/${MEETING}/share`, { headers: session(uid) }),
      route(`/${MEETING}/share`),
      env
    );
    expect(res.status).toBe(405);
  });

  // The picture is optional: the hosted page renders the table as HTML, so a
  // device with no PNG encoder still gets a working link.
  it('publishes without the pictures rather than refusing', async () => {
    const { uid } = await activated();
    await timedMeeting(uid);

    const res = await share(uid, { png: null, previewPng: null });

    expect(res.status).toBe(200);
    expect(bucket.store.size).toBe(0);
  });
});

describe('GET /r/<token>', () => {
  async function shared({ title } = {}) {
    const activation = await activated();
    await timedMeeting(activation.uid);
    const body = await (await share(activation.uid, { title })).json();
    return { ...activation, ...body };
  }

  const page = (token) => {
    const url = new URL(`${ORIGIN}/r/${token}`);
    return handleSharedReport(new Request(url), url, env);
  };

  it('renders the meeting server-side, with no credential of any kind', async () => {
    const { token } = await shared();

    const res = await page(token);
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('Downtown Speakers');
    // The table is in the bytes: a crawler does not run JavaScript, and neither
    // does whoever opens the link in a webview with no bundle anywhere near it.
    expect(html).toContain('Alice');
    expect(html).toContain('Bob');
    expect(html).toContain('5:50');
  });

  it('points its OG image at the public asset route', async () => {
    const { token, clubId } = await shared();

    const html = await (await page(token)).text();

    expect(html).toContain(
      `<meta property="og:image" content="${ORIGIN}/api/club-assets/${clubId}/r-${token}.png">`
    );
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    // Absolute, because an OG tag cannot be relative.
    expect(html).toContain(`<meta property="og:url" content="${ORIGIN}/r/${token}">`);
  });

  it('describes the meeting in the preview card', async () => {
    const { token } = await shared({ title: 'Humorous Speech Contest' });

    const html = await (await page(token)).text();

    expect(html).toContain('Downtown Speakers — Humorous Speech Contest');
    expect(html).toContain('2 speeches · 1 over time');
  });

  it('is noindex with a short public cache', async () => {
    const { token } = await shared();

    const res = await page(token);

    // Unguessable rather than secret: public enough for a crawler to fetch,
    // never something the club asked to have indexed.
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(await res.text()).toContain('<meta name="robots" content="noindex">');
  });

  it('is a real 404 for a token nobody minted', async () => {
    await shared();

    expect((await page('ZZZZZZZZZZZZZZZZ')).status).toBe(404);
    expect((await page('not-a-token')).status).toBe(404);
    expect((await page('')).status).toBe(404);
    // And never cached, unlike the page itself.
    expect((await page('ZZZZZZZZZZZZZZZZ')).headers.get('cache-control')).toBe('no-store');
  });

  it('escapes whatever the club typed rather than letting it become markup', async () => {
    const activation = await activated({ name: 'Downtown <script>alert(1)</script>' });
    await timedMeeting(activation.uid);
    const { token } = await (await share(activation.uid, { title: '"><img onerror=x>' })).json();

    const html = await (await page(token)).text();

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img onerror=x>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('answers a HEAD without a body, for a preview fetcher that only wants the tags', async () => {
    const { token } = await shared();
    const url = new URL(`${ORIGIN}/r/${token}`);

    const res = await handleSharedReport(new Request(url, { method: 'HEAD' }), url, env);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });
});

describe('routing', () => {
  const ctx = { waitUntil: () => {} };
  const assets = {
    fetch: vi.fn(() => Promise.resolve(new Response('shell', { status: 200, headers: { 'x-asset-path': '/index.html' } }))),
  };

  it('serves /r/<token> from the Worker rather than the SPA shell', async () => {
    const activation = await activated();
    await timedMeeting(activation.uid);
    const { token } = await (await share(activation.uid)).json();

    const res = await worker.fetch(
      new Request(`${ORIGIN}/r/${token}`, { headers: { host: 'www.timer.simple-tech.app' } }),
      { ...env, ASSETS: assets },
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBeNull();
    // The security headers still land on it, so the page gets ROOT_CSP.
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(await res.text()).toContain('Downtown Speakers');
  });

  it('canonicalizes a link pasted against the apex host', async () => {
    const res = await worker.fetch(
      new Request('https://timer.simple-tech.app/r/ZZZZZZZZZZZZZZZZ', { headers: { host: 'timer.simple-tech.app' } }),
      { ...env, ASSETS: assets },
      ctx
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/r/ZZZZZZZZZZZZZZZZ');
  });
});

/**
 * Poll winners on the shared page (#80, AC-17, Q6). Each category names its
 * winners, ties included; a category nobody voted in says "No votes"; a
 * meeting with no poll looks exactly as it did before polls existed.
 */
describe('poll winners on /r/<token>', () => {
  const page = (token) => {
    const url = new URL(`${ORIGIN}/r/${token}`);
    return handleSharedReport(new Request(url), url, env);
  };

  const POLL_ID = 'ABCDEFGHJKMNPQRS';

  beforeEach(() => {
    env.POLL_ROOM = makeDurableObjectNamespace(PollRoom, () => env);
  });

  const pollReq = (uid) =>
    new Request(`https://x/api/club/meetings/${MEETING}/polls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...session(uid) },
      body: JSON.stringify({ pollId: POLL_ID }),
    });

  /** A poll `owner` ran and closed; `votes[cat][cand]` link votes each. The archive reads it from the room. */
  async function runPoll(owner, categories, votes) {
    const room = roomFor(env, POLL_ID);
    const ownerHash = ownerHashFor(env, POLL_ID, owner);
    await askRoom(room, { op: 'create', id: POLL_ID, ownerHash, midHash: null, expiresAt: Date.now() + 60 * 60 * 1000, ballot: { categories } });
    let voter = 0;
    for (const [c, perCandidate] of votes.entries()) {
      for (const [j, n] of perCandidate.entries()) {
        for (let k = 0; k < n; k += 1) {
          voter += 1;
          // eslint-disable-next-line no-await-in-loop
          await askRoom(room, { op: 'vote', choices: { [c]: j }, voterHash: `voter-${voter}`, path: 'link' });
        }
      }
    }
    await askRoom(room, { op: 'close', ownerHash });
  }

  /** A poll as the archive stores it, for the renderer on its own. */
  const closedPoll = {
    pollId: POLL_ID,
    closedAt: NOW,
    categories: [
      { role: 'Table Topics Speech', label: 'Best Table Topics Speaker', candidates: ['Carol', 'Dmitri'], counts: [4, 4], winners: ['Carol', 'Dmitri'] },
      { role: 'Standard Speech', label: 'Best Speaker', candidates: ['Eleanor'], counts: [5], winners: ['Eleanor'] },
      { role: 'Table Topics Evaluation', candidates: ['Frank'], counts: [0], winners: [] },
    ],
  };

  const CATEGORIES = [
    { role: 'Table Topics Speech', label: 'Best Table Topics Speaker', candidates: ['Carol', 'Dmitri'] },
    { role: 'Standard Speech', label: 'Best Speaker', candidates: ['Eleanor'] },
    { role: 'Table Topics Evaluation', candidates: ['Frank'] },
  ];

  it('lists each category with its winners, ties included, and "No votes" for an empty one', async () => {
    const { uid } = await activated();
    await timedMeeting(uid);
    await runPoll(uid, CATEGORIES, [[4, 4], [5], [0]]);
    const posted = await handleClubMeetings(pollReq(uid), route(`/${MEETING}/polls`), env);
    expect(posted.ok).toBe(true);
    const { token } = await (await share(uid)).json();

    const html = await (await page(token)).text();

    expect(html).toContain('Best Table Topics Speaker');
    expect(html).toContain('Carol');
    expect(html).toContain('Dmitri');
    expect(html).toContain('Best Speaker');
    expect(html).toContain('Eleanor');
    // No label: the role names the category.
    expect(html).toContain('Table Topics Evaluation');
    expect(html).toContain('No votes');
  });

  it('escapes a winner\'s name rather than letting it become markup', async () => {
    const { uid } = await activated();
    await timedMeeting(uid);
    await runPoll(uid, [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['<script>x</script>'] }], [[1]]);
    await handleClubMeetings(pollReq(uid), route(`/${MEETING}/polls`), env);
    const { token } = await (await share(uid)).json();

    const html = await (await page(token)).text();
    expect(html).toContain('Best Speaker');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });

  it('renders a meeting with no poll exactly as before', () => {
    const meeting = { date: '2026-09-29', title: null, speeches: [speech()] };
    const base = { clubName: 'Downtown Speakers', primaryColor: '#772432', logoUrl: null, imageUrl: 'i', canonicalUrl: 'c', fullImageUrl: 'f' };

    const without = renderSharePage({ ...base, meeting });
    expect(renderSharePage({ ...base, meeting: { ...meeting, polls: [] } })).toBe(without);
    expect(without).not.toContain('No votes');
    expect(without).not.toMatch(/winner/i);
  });

  it('renders the winners straight from meeting.polls', () => {
    const html = renderSharePage({
      clubName: 'Downtown Speakers',
      primaryColor: '#772432',
      logoUrl: null,
      imageUrl: 'i',
      canonicalUrl: 'c',
      fullImageUrl: 'f',
      meeting: { date: '2026-09-29', title: null, speeches: [speech()], polls: [closedPoll] },
    });
    expect(html).toContain('Carol');
    expect(html).toContain('Eleanor');
    expect(html).toContain('No votes');
  });
});
