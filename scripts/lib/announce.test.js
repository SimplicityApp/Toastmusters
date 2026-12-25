import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_BATCH,
  addressOf,
  batchKey,
  campaignProblems,
  cancelScheduled,
  loadAudience,
  parseScheduleTime,
  renderMessage,
  scheduledSends,
  selectRecipients,
  sendAnnouncement,
  sendProblems,
} from './announce.mjs';
import { unsubscribeUrl, verifyUnsubscribe } from '../../worker/unsubscribe.js';
import { PROMOTION } from '../../packages/shared/promotion.js';

const here = dirname(fileURLToPath(import.meta.url));
const draft = JSON.parse(readFileSync(join(here, '..', 'announcements', '2027-01-pro-launch.json'), 'utf8'));

const campaign = {
  id: 'test-campaign',
  from: 'Toastmusters Timer <hello@updates.example.com>',
  replyTo: 'owner@example.com',
  subject: 'News',
  preheader: 'Preview text',
  paragraphs: ['First paragraph.', 'See https://www.toastmusters.com/pro, then <b>reply</b>.'],
  cta: { label: 'Open', url: 'https://www.toastmusters.com/pro' },
  signoff: ['Thanks,', 'Owner'],
  sender: { name: 'Toastmusters Timer', contactEmail: 'owner@example.com' },
};

/** A store with the same three calls as scripts/lib/wrangler-kv.mjs. */
function memoryStore(seed = {}) {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    data,
    listKeys: vi.fn(async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)).sort()),
    getMany: vi.fn(async (keys) => new Map(keys.map((k) => [k, data.get(k) ?? null]))),
    putMany: vi.fn(async (entries) => {
      for (const { key, value } of entries) data.set(key, value);
    }),
  };
}

const contact = (email, firstName = null, updatedAt = 1) => ({ email, firstName, lastName: null, updatedAt });

describe('the campaign file', () => {
  it('the checked-in Pro launch campaign is valid and approved: only the address and the keys stand between it and a live send', () => {
    const ready = { postalAddress: '1 Main St', signingKey: 'k', apiKey: 'k' };
    expect(campaignProblems(draft)).toEqual([]);
    expect(sendProblems(draft, ready)).toEqual([]);
    expect(sendProblems({ ...draft, draft: true }, ready)).toEqual([
      'The campaign is marked "draft": true. Remove it once the copy is final.',
    ]);
  });

  it('the Pro launch draft states the offer only as PROMOTION does, and every link in it names the email', () => {
    const copy = [draft.subject, draft.preheader, ...draft.paragraphs, draft.cta.label].join('\n');
    // Every price and the date in the offer's fine print, and the date the offer really ends.
    const facts = PROMOTION.terms.match(/CA\$\d+(\.\d{2})?|[A-Z][a-z]+ \d{1,2}, \d{4}/g);
    expect(facts).toEqual(['February 28, 2027', 'CA$39.99', 'CA$59.99', 'CA$7.99']);
    const ends = new Date(PROMOTION.ends).toLocaleDateString('en-US', { timeZone: 'America/Toronto', month: 'long', day: 'numeric', year: 'numeric' });
    // The owner's copy (2026-12-21) names no price and sends people to the Pro page. A launch
    // price it mentions ends when the offer does.
    if (/launch price/i.test(copy)) expect(copy).toContain(ends);
    // A price in the copy is one of the offer's, and then all of them are there: #258, an
    // introductory price that renews at the regular price it names.
    const prices = copy.match(/CA\$\d+(\.\d{2})?/g) ?? [];
    for (const price of prices) expect(facts).toContain(price);
    if (prices.length) {
      for (const fact of facts) expect(copy).toContain(fact);
      expect(copy).toMatch(/introductory price/i);
    }
    // Never a saving against a price.
    expect(copy).not.toMatch(/%|\bwas\b|\boff\b/i);
    // ?source= on every link, so a checkout on the website names the email (PRO_LAUNCH_ANALYTICS.md).
    const links = [...draft.paragraphs.join(' ').matchAll(/https:\/\/\S+/g)].map((m) => m[0]).concat(draft.cta.url);
    for (const link of links) expect(new URL(link).searchParams.get('source')).toBe('email_pro_launch');
  });

  it('names every missing piece a message needs', () => {
    const problems = campaignProblems({ id: 'bad id', from: 'nobody', subject: '', paragraphs: [], cta: { label: 'x', url: 'http://x' }, sender: {} });
    expect(problems).toHaveLength(7);
    expect(problems.join(' ')).toMatch(/"id".*"from".*"subject".*"paragraphs".*"cta".*"sender.name".*"sender.contactEmail"/);
  });

  it('takes a pause in whole days and a segment by name only', () => {
    expect(campaignProblems({ ...campaign, minDaysSinceLast: 0, segment: 'early-users' })).toEqual([]);
    for (const bad of [{ minDaysSinceLast: '14' }, { minDaysSinceLast: -1 }, { segment: '../list' }, { segment: '' }, { segment: null }]) {
      expect(campaignProblems({ ...campaign, ...bad })).toHaveLength(1);
    }
  });

  it('takes a greeting as plain words, since the name and the end mark are added', () => {
    expect(campaignProblems({ ...campaign, greeting: 'Happy holidays' })).toEqual([]);
    for (const greeting of ['', ' ', 'Happy holidays!', 'Happy holidays,', 'x'.repeat(61), 'Happy\nholidays', 5, null]) {
      expect(campaignProblems({ ...campaign, greeting })).toHaveLength(1);
    }
  });

  it('names a field it does not know, so a misspelled segment never means everyone', () => {
    expect(campaignProblems({ ...campaign, segments: 'early', minDaySinceLast: 30 })).toEqual(['Not a campaign field: "segments", "minDaySinceLast".']);
  });

  it('a live send also needs the mailing address (CASL), the signing key and the provider key', () => {
    expect(sendProblems(campaign, { postalAddress: ' ', signingKey: '', apiKey: '' })).toHaveLength(3);
    expect(sendProblems(campaign, { postalAddress: '1 Main St', signingKey: 'k', apiKey: 'k' })).toEqual([]);
  });

  it('reads the address out of "Name <address>"', () => {
    expect(addressOf('Toastmusters Timer <hello@x.com>')).toBe('hello@x.com');
    expect(addressOf('hello@x.com')).toBe('hello@x.com');
  });
});

describe('who gets it', () => {
  /** Everyone in the seed said yes, unless `saidYes` names who did. */
  async function audience(seed, { saidYes } = {}) {
    const uids = saidYes ?? Object.keys(seed).filter((k) => k.startsWith('contact:zoom:')).map((k) => k.slice('contact:zoom:'.length));
    return loadAudience(memoryStore({ ...seed, ...Object.fromEntries(uids.map((uid) => [`optin:zoom:${uid}`, { optedInAt: 1 }])) }));
  }

  it('writes only to people who said yes, at whichever of their accounts, and an opt-out still wins', async () => {
    const a = await audience(
      {
        'contact:zoom:yes': contact('yes@example.com'),
        'contact:zoom:silent': contact('silent@example.com'),
        'contact:zoom:changed-mind': contact('changed@example.com'),
        'optout:zoom:changed-mind': { optedOutAt: 2 },
        'contact:zoom:work': contact('shared@example.com', null, 2),
        'contact:zoom:home': contact('shared@example.com', null, 1),
      },
      { saidYes: ['yes', 'changed-mind', 'home', 'uninstalled'] }
    );
    const { recipients, counts, rows } = selectRecipients(a, 'c');
    expect(recipients.map((r) => r.uid)).toEqual(['work', 'yes']);
    expect(counts).toMatchObject({ noOptIn: 1, optedOut: 1, duplicate: 1, recipients: 2 });
    expect(rows.find((r) => r.uid === 'silent').status).toBe('no-opt-in');
    // A test send names its one person, who is the owner.
    expect(selectRecipients(a, 'c', { only: 'silent' }).recipients.map((r) => r.uid)).toEqual(['silent']);
  });

  it('has no campaign field that writes to people who never said yes', () => {
    for (const field of ['audience', 'everyone', 'requireOptIn', 'consent']) {
      expect(campaignProblems({ ...campaign, [field]: 'all' })).toEqual([`Not a campaign field: "${field}".`]);
    }
  });

  it('skips opted-out users, contacts with no address and anyone this campaign already reached', async () => {
    const a = await audience({
      'contact:zoom:u1': contact('one@example.com', 'One'),
      'contact:zoom:u2': contact('two@example.com'),
      'contact:zoom:u3': contact(null, 'NoMail'),
      'contact:zoom:u4': contact('four@example.com'),
      'contact:zoom:u5': 'not json',
      'optout:zoom:u2': { optedOutAt: 1 },
      'maillog:zoom:u4': { 'test-campaign': { at: 1, to: 'four@example.com', id: 'x' } },
      'maillog:zoom:u1': { 'older-campaign': { at: 1, to: 'one@example.com', id: 'y' } },
    });
    const { recipients, counts } = selectRecipients(a, 'test-campaign');
    expect(recipients).toEqual([{ uid: 'u1', uids: ['u1'], email: 'one@example.com', firstName: 'One' }]);
    expect(counts).toEqual({ contacts: 5, noEmail: 2, badId: 0, optedOut: 1, alreadySent: 1, noOptIn: 0, notInSegment: 0, tooSoon: 0, duplicate: 0, notSelected: 0, recipients: 1 });
  });

  it('sends one message per address, and an opt-out under either uid covers the address', async () => {
    const shared = await audience({
      'contact:zoom:old': contact('Same@Example.com', 'Old', 1),
      'contact:zoom:new': contact('same@example.com', 'New', 2),
    });
    const { recipients, counts } = selectRecipients(shared, 'c');
    expect(recipients).toEqual([{ uid: 'new', uids: ['new', 'old'], email: 'same@example.com', firstName: 'New' }]);
    expect(counts.duplicate).toBe(1);

    const optedOut = await audience({
      'contact:zoom:old': contact('same@example.com', 'Old', 1),
      'contact:zoom:new': contact('same@example.com', 'New', 2),
      'optout:zoom:old': { optedOutAt: 1 },
    });
    expect(selectRecipients(optedOut, 'c').recipients).toEqual([]);
  });

  it('--only picks one contact by uid or by address, still honouring the opt-out', async () => {
    const a = await audience({
      'contact:zoom:u1': contact('one@example.com'),
      'contact:zoom:u2': contact('two@example.com'),
      'contact:zoom:u3': contact('three@example.com'),
      'optout:zoom:u3': { optedOutAt: 1 },
    });
    expect(selectRecipients(a, 'c', { only: 'u2' }).recipients.map((r) => r.uid)).toEqual(['u2']);
    expect(selectRecipients(a, 'c', { only: 'ONE@example.com' }).recipients.map((r) => r.uid)).toEqual(['u1']);
    expect(selectRecipients(a, 'c', { only: 'u3' }).recipients).toEqual([]);
  });

  it('leaves alone anyone another campaign wrote to lately, or is about to, under any uid at the address', async () => {
    const now = Date.parse('2027-02-01T12:00:00Z');
    const daysAgo = (days) => now - days * 86_400_000;
    const a = await audience({
      'contact:zoom:fresh': contact('fresh@example.com'),
      'contact:zoom:recent': contact('recent@example.com'),
      'contact:zoom:long-ago': contact('long-ago@example.com'),
      'contact:zoom:waiting': contact('waiting@example.com'),
      'contact:zoom:pair-1': contact('pair@example.com', null, 2),
      'contact:zoom:pair-2': contact('pair@example.com', null, 1),
      'maillog:zoom:recent': { older: { at: daysAgo(13) } },
      'maillog:zoom:long-ago': { older: { at: daysAgo(15) } },
      // Scheduled a month ago for tomorrow: what counts is when it arrives.
      'maillog:zoom:waiting': { older: { at: daysAgo(29), scheduledFor: '2027-02-02T12:00:00.000Z' } },
      'maillog:zoom:pair-2': { older: { at: daysAgo(1) } },
    });
    const { recipients, counts, rows } = selectRecipients(a, 'c', { minDaysSinceLast: 14, now });
    expect(recipients.map((r) => r.uid)).toEqual(['fresh', 'long-ago']);
    expect(counts).toMatchObject({ tooSoon: 4, duplicate: 0, recipients: 2 });
    expect(rows.find((r) => r.uid === 'recent')).toMatchObject({ status: 'too-soon', lastAt: daysAgo(13) });
    expect(selectRecipients(a, 'c', { minDaysSinceLast: 0, now }).counts.tooSoon).toBe(0);
    // A test send names its one person.
    expect(selectRecipients(a, 'c', { minDaysSinceLast: 14, now, only: 'recent' }).recipients.map((r) => r.uid)).toEqual(['recent']);
  });

  it('keeps to a segment, and a test send still reaches the one person it names', async () => {
    const a = await audience({
      'contact:zoom:in': contact('in@example.com'),
      'contact:zoom:out': contact('out@example.com'),
      'contact:zoom:gone': contact('gone@example.com'),
      'optout:zoom:gone': { optedOutAt: 1 },
    });
    const segment = new Set(['in', 'gone', 'never-stored']);
    const { recipients, counts, rows } = selectRecipients(a, 'c', { segment });
    expect(recipients.map((r) => r.uid)).toEqual(['in']);
    expect(counts).toMatchObject({ optedOut: 1, notInSegment: 1, recipients: 1 });
    expect(rows.find((r) => r.uid === 'out').status).toBe('not-in-segment');
    expect(selectRecipients(a, 'c', { segment, only: 'out' }).recipients.map((r) => r.uid)).toEqual(['out']);
    expect(selectRecipients(a, 'c', { segment, only: 'gone' }).recipients).toEqual([]);
  });

  it("leaves out, and counts, a uid no unsubscribe link can be signed for, so the dry run shows it", async () => {
    const a = await audience({ 'contact:zoom:ok': contact('ok@example.com'), 'contact:zoom:has space': contact('odd@example.com') });
    const { recipients, counts } = selectRecipients(a, 'c');
    expect(recipients.map((r) => r.uid)).toEqual(['ok']);
    expect(counts.badId).toBe(1);
  });

  it('orders recipients by uid, so a rerun cuts the same batches', async () => {
    const a = await audience({ 'contact:zoom:b': contact('b@example.com'), 'contact:zoom:a': contact('a@example.com') });
    expect(selectRecipients(a, 'c').recipients.map((r) => r.uid)).toEqual(['a', 'b']);
  });

  it('keeps only a plain first name for the greeting', async () => {
    const a = await audience({ 'contact:zoom:u1': contact('one@example.com', 'Ana\u0000‮'), 'contact:zoom:u2': contact('two@example.com', 'x'.repeat(51)) });
    expect(selectRecipients(a, 'c').recipients.map((r) => r.firstName)).toEqual(['Ana', null]);
  });
});

describe('the contact list', () => {
  it('gives every contact one row saying what this campaign does with it, matching the counts', async () => {
    const store = memoryStore({
      'contact:zoom:a': contact('a@example.com', 'Ann', 1),
      'contact:zoom:b': { email: 'B@Example.com', firstName: 'Bo', lastName: 'Lee', updatedAt: 5 },
      'contact:zoom:b2': contact('b@example.com', null, 2),
      'contact:zoom:c': contact('c@example.com'),
      'contact:zoom:d': contact('d@example.com'),
      'contact:zoom:e': contact('not-an-address'),
      'contact:zoom:f': contact('f@example.com'),
      ...Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((uid) => [`optin:zoom:${uid}`, { optedInAt: 1 }])),
      'optout:zoom:c': { optedOutAt: 1 },
      'maillog:zoom:d': { 'test-campaign': { at: 7, to: 'd@example.com', id: 'x', scheduledFor: '2027-01-05T14:00:00.000Z' } },
    });
    const { rows, counts } = selectRecipients(await loadAudience(store), 'test-campaign');
    expect(rows.map((r) => [r.uid, r.email, r.status])).toEqual([
      ['a', 'a@example.com', 'recipient'],
      ['b', 'b@example.com', 'recipient'],
      ['b2', 'b@example.com', 'duplicate'],
      ['c', 'c@example.com', 'opted-out'],
      ['d', 'd@example.com', 'already-sent'],
      ['f', 'f@example.com', 'no-opt-in'],
      ['e', 'not-an-address', 'no-email'],
    ]);
    expect(rows.find((r) => r.uid === 'b')).toMatchObject({ name: 'Bo Lee', updatedAt: 5 });
    expect(rows.find((r) => r.uid === 'b2').sameAs).toBe('b');
    expect(rows.find((r) => r.uid === 'd')).toMatchObject({ sentAt: 7, scheduledFor: '2027-01-05T14:00:00.000Z' });
    expect(rows.filter((r) => r.status === 'recipient')).toHaveLength(counts.recipients);
    expect(rows).toHaveLength(counts.contacts);
  });
});

describe('the message', () => {
  const context = { unsubscribeUrl: 'https://www.toastmusters.com/unsubscribe?u=u1&s=sig', postalAddress: '1 Main St, Montreal QC', origin: 'https://www.toastmusters.com' };

  it('identifies the sender, says why it came, and carries the unsubscribe link in the body and the headers', () => {
    const message = renderMessage(campaign, { uid: 'u1', email: 'one@example.com', firstName: 'Ana' }, context);
    expect(message).toMatchObject({ from: campaign.from, to: 'one@example.com', replyTo: 'owner@example.com', subject: 'News' });
    expect(message.headers).toEqual({
      'List-Unsubscribe': '<https://www.toastmusters.com/unsubscribe?u=u1&s=sig>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    // What Resend hands back with a bounce or a complaint (worker/resend-webhook.js).
    expect(message.tags).toEqual([
      { name: 'campaign', value: 'test-campaign' },
      { name: 'uid', value: 'u1' },
    ]);
    for (const body of [message.text, message.html]) {
      expect(body).toContain('Hi Ana,');
      expect(body).toContain('1 Main St, Montreal QC');
      expect(body).toContain('owner@example.com');
      expect(body).toContain('https://www.toastmusters.com/privacy');
      expect(body).toContain('you turned on emails about new features in Toastmusters Timer');
    }
    expect(message.text).toContain('Unsubscribe: https://www.toastmusters.com/unsubscribe?u=u1&s=sig');
    expect(message.html).toContain('<a href="https://www.toastmusters.com/unsubscribe?u=u1&amp;s=sig"');
    expect(message.text).toContain('Open: https://www.toastmusters.com/pro');
  });

  it('escapes the copy in the HTML part and links its https URLs; no images, nothing that tracks', () => {
    const { html } = renderMessage(campaign, { uid: 'u1', email: 'one@example.com', firstName: '<i>Ana</i>' }, context);
    expect(html).toContain('Hi &lt;i&gt;Ana&lt;/i&gt;,');
    expect(html).toContain('then &lt;b&gt;reply&lt;/b&gt;.');
    expect(html).toContain('<a href="https://www.toastmusters.com/pro" style="color:#772432">https://www.toastmusters.com/pro</a>,');
    expect(html).not.toMatch(/<img/i);
  });

  it("opens with the campaign's own greeting when it has one, with the name or without", () => {
    const seasonal = { ...campaign, greeting: 'Happy holidays' };
    const named = renderMessage(seasonal, { uid: 'u1', email: 'one@example.com', firstName: 'Ana' }, context);
    expect(named.text.startsWith('Happy holidays, Ana!\n')).toBe(true);
    expect(named.html).toContain('>Happy holidays, Ana!</p>');
    const unnamed = renderMessage(seasonal, { uid: 'u1', email: 'one@example.com', firstName: null }, context);
    expect(unnamed.text.startsWith('Happy holidays!\n')).toBe(true);
    for (const body of [named.text, named.html, unnamed.text, unnamed.html]) expect(body).not.toMatch(/\bHi\b/);
  });

  it('greets without a name when Zoom gave none, and marks a missing address loudly', () => {
    const message = renderMessage(campaign, { uid: 'u1', email: 'one@example.com', firstName: null }, { ...context, postalAddress: '' });
    expect(message.text.startsWith('Hi,\n')).toBe(true);
    expect(message.text).toContain('[mailing address: set ANNOUNCE_POSTAL_ADDRESS]');
  });

  it("links to the Worker's unsubscribe page with a signature it accepts", () => {
    const url = new URL(unsubscribeUrl('https://www.toastmusters.com', 'key', 'u1'));
    expect(verifyUnsubscribe('key', url.searchParams.get('u'), url.searchParams.get('s'))).toBe(true);
  });
});

describe('sending', () => {
  const people = (n) => Array.from({ length: n }, (_, i) => ({ uid: `u${String(i).padStart(3, '0')}`, email: `p${i}@example.com`, firstName: null }));
  const render = (r) => ({ to: r.email, subject: 'News' });
  const accepting = () => ({ sendBatch: vi.fn(async (messages) => ({ ok: true, ids: messages.map((m) => `id-${m.to}`) })) });
  const run = (overrides) =>
    sendAnnouncement({ campaign, render, store: memoryStore(), mailLogs: new Map(), sleep: async () => {}, now: () => 42, ...overrides });

  it(`sends in batches of at most ${MAX_BATCH} and logs who got it, when, and the provider id; never a body`, async () => {
    const store = memoryStore();
    const provider = accepting();
    const summary = await run({ recipients: people(150), provider, store });

    expect(summary).toMatchObject({ sent: 150, batches: 2, stopped: null });
    expect(provider.sendBatch.mock.calls.map(([m]) => m.length)).toEqual([100, 50]);
    expect(JSON.parse(store.data.get('maillog:zoom:u000'))).toEqual({ 'test-campaign': { at: 42, to: 'p0@example.com', id: 'id-p0@example.com' } });
    expect([...store.data.values()].join()).not.toContain('News');
  });

  it('gives each batch an idempotency key of the campaign and exactly who is in it', async () => {
    const provider = accepting();
    await run({ recipients: people(2), provider });
    expect(provider.sendBatch.mock.calls[0][1]).toEqual({ idempotencyKey: batchKey('test-campaign', ['u000', 'u001']) });
    expect(batchKey('test-campaign', ['u000', 'u001'])).not.toBe(batchKey('test-campaign', ['u000']));
  });

  it('keeps what the log held from earlier campaigns', async () => {
    const store = memoryStore();
    const mailLogs = new Map([['u000', { older: { at: 1, to: 'p0@example.com', id: 'old' } }]]);
    await run({ recipients: people(1), provider: accepting(), store, mailLogs });
    expect(Object.keys(JSON.parse(store.data.get('maillog:zoom:u000')))).toEqual(['older', 'test-campaign']);
  });

  it('honours --limit', async () => {
    const provider = accepting();
    expect((await run({ recipients: people(5), provider, limit: 3 })).sent).toBe(3);
  });

  it('skips anyone who opted out after the run began', async () => {
    const store = memoryStore({ 'optout:zoom:u001': { optedOutAt: 1 } });
    const provider = accepting();
    const summary = await run({ recipients: people(3), provider, store });
    expect(summary).toMatchObject({ sent: 2, optedOutDuringRun: 1 });
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.to)).toEqual(['p0@example.com', 'p2@example.com']);
  });

  it('skips an address when another uid at it opted out after the run began', async () => {
    const store = memoryStore({ 'optout:zoom:old': { optedOutAt: 1 } });
    const provider = accepting();
    const recipients = [{ uid: 'new', uids: ['new', 'old'], email: 'same@example.com', firstName: null }];
    const summary = await run({ recipients, provider, store });
    expect(summary).toMatchObject({ sent: 0, optedOutDuringRun: 1 });
    expect(provider.sendBatch).not.toHaveBeenCalled();
  });

  it('stops at a daily quota with the rest untouched, so the same command resumes tomorrow', async () => {
    const store = memoryStore();
    const provider = {
      sendBatch: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, ids: [] })
        .mockResolvedValueOnce({ ok: false, stop: 'quota', status: 429, name: 'daily_quota_exceeded', message: 'quota' }),
    };
    const summary = await run({ recipients: people(150), provider, store });
    expect(summary).toMatchObject({ sent: 100, batches: 1, stopped: { reason: 'quota', name: 'daily_quota_exceeded' } });
    expect([...store.data.keys()].filter((k) => k.startsWith('maillog:'))).toHaveLength(100);
  });

  it('retries a rate limit with the same key after the pause the provider asks for', async () => {
    const sleep = vi.fn(async () => {});
    const provider = {
      sendBatch: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, retry: true, status: 429, name: 'rate_limit_exceeded', message: 'slow down', retryAfterMs: 1500 })
        .mockResolvedValueOnce({ ok: true, ids: ['a'] }),
    };
    const summary = await run({ recipients: people(1), provider, sleep });
    expect(summary.sent).toBe(1);
    expect(sleep).toHaveBeenCalledWith(1500);
    expect(provider.sendBatch.mock.calls[0][1]).toEqual(provider.sendBatch.mock.calls[1][1]);
  });

  it('gives up on a batch that keeps failing, and sends nothing after it', async () => {
    const provider = { sendBatch: vi.fn(async () => ({ ok: false, retry: true, status: 503, name: 'http_503', message: 'down' })) };
    const summary = await run({ recipients: people(150), provider });
    expect(summary).toMatchObject({ sent: 0, stopped: { reason: 'fatal' } });
    expect(provider.sendBatch).toHaveBeenCalledTimes(5);
  });

  it('tells onBatch about each accepted batch, and keeps going when it fails', async () => {
    const onBatch = vi.fn().mockRejectedValueOnce(new Error('posthog down')).mockResolvedValue();
    const lines = [];
    const summary = await run({ recipients: people(150), provider: accepting(), onBatch, print: (l) => lines.push(l) });
    expect(summary).toMatchObject({ sent: 150, batches: 2, stopped: null });
    expect(onBatch.mock.calls.map(([b]) => b.recipients.length)).toEqual([100, 50]);
    expect(onBatch.mock.calls[0][0].ids[0]).toBe('id-p0@example.com');
    expect(lines.join('\n')).toMatch(/recording it failed: posthog down/);
  });

  it('stops when a batch went out but could not be logged, naming who', async () => {
    const store = memoryStore();
    store.putMany = vi.fn(async () => {
      throw new Error('kv down');
    });
    const provider = accepting();
    const summary = await run({ recipients: people(150), provider, store });
    expect(summary).toMatchObject({ sent: 100, stopped: { reason: 'log' } });
    expect(summary.logFailures[0].uids).toHaveLength(100);
    expect(provider.sendBatch).toHaveBeenCalledTimes(1);
    expect(store.putMany).toHaveBeenCalledTimes(3);
  });
});

describe('scheduling', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const DAY = 86_400_000;

  it('takes an ISO time with its zone, as UTC', () => {
    expect(parseScheduleTime('2027-01-05T14:00Z', NOW)).toEqual({ iso: '2027-01-05T14:00:00.000Z' });
    expect(parseScheduleTime('2027-01-05T09:00:00-05:00', NOW)).toEqual({ iso: '2027-01-05T14:00:00.000Z' });
  });

  it('refuses a time without a zone, in words, too soon, in the past or more than 30 days ahead', () => {
    for (const value of ['2027-01-05T14:00', 'tomorrow at 9am', '2027-01-05', '', undefined]) {
      expect(parseScheduleTime(value, NOW).problem).toMatch(/with its zone/);
    }
    expect(parseScheduleTime('2026-12-17T12:05Z', NOW).problem).toMatch(/at least 10 minutes/);
    expect(parseScheduleTime('2026-12-16T12:00Z', NOW).problem).toMatch(/at least 10 minutes/);
    expect(parseScheduleTime(new Date(NOW + 31 * DAY).toISOString(), NOW).problem).toMatch(/at most 30 days/);
    expect(parseScheduleTime(new Date(NOW + 29 * DAY).toISOString(), NOW).iso).toBeDefined();
  });

  const people = (n) => Array.from({ length: n }, (_, i) => ({ uid: `u${i}`, email: `p${i}@example.com`, firstName: null }));
  const accepting = () => ({ sendBatch: vi.fn(async (messages) => ({ ok: true, ids: messages.map((m) => `id-${m.to}`) })) });
  const at = '2027-01-05T14:00:00.000Z';

  it('hands every message over with its delivery time and logs it as scheduled for then', async () => {
    const store = memoryStore();
    const provider = accepting();
    const summary = await sendAnnouncement({
      recipients: people(2), campaign, provider, store, mailLogs: new Map(), scheduledAt: at,
      render: (r) => ({ to: r.email }), now: () => NOW, sleep: async () => {},
    });
    expect(summary).toMatchObject({ sent: 2, stopped: null });
    expect(provider.sendBatch.mock.calls[0][0].map((m) => m.scheduledAt)).toEqual([at, at]);
    expect(JSON.parse(store.data.get('maillog:zoom:u0'))).toEqual({
      'test-campaign': { at: NOW, to: 'p0@example.com', id: 'id-p0@example.com', scheduledFor: at },
    });
  });

  it('stops rather than hand over a batch whose time has nearly come', async () => {
    const provider = accepting();
    const summary = await sendAnnouncement({
      recipients: people(2), campaign, provider, store: memoryStore(), mailLogs: new Map(), scheduledAt: at,
      render: (r) => ({ to: r.email }), now: () => Date.parse(at) - 30_000, sleep: async () => {},
    });
    expect(summary).toMatchObject({ sent: 0, stopped: { reason: 'late' } });
    expect(provider.sendBatch).not.toHaveBeenCalled();
  });

  const logs = () =>
    new Map([
      ['a', { 'test-campaign': { at: 1, to: 'a@example.com', id: 'em-a', scheduledFor: at }, older: { at: 0, to: 'a@example.com', id: 'x' } }],
      ['b', { 'test-campaign': { at: 1, to: 'b@example.com', id: 'em-b', scheduledFor: at } }],
      ['c', { 'test-campaign': { at: 1, to: 'c@example.com', id: 'em-c', scheduledFor: '2026-12-17T11:00:00.000Z' } }],
      ['d', { 'test-campaign': { at: 1, to: 'd@example.com', id: 'em-d' } }],
      ['e', { other: { at: 1, to: 'e@example.com', id: 'em-e', scheduledFor: at } }],
    ]);

  it("finds this campaign's emails still waiting for their time, and counts the ones already due", () => {
    const { pending, past } = scheduledSends(logs(), 'test-campaign', NOW);
    expect(pending).toEqual([
      { uid: 'a', id: 'em-a', scheduledFor: at },
      { uid: 'b', id: 'em-b', scheduledFor: at },
    ]);
    expect(past).toBe(1);
  });

  it('cancels each one and takes it out of the log, keeping other campaigns', async () => {
    const store = memoryStore();
    const mailLogs = logs();
    const provider = { cancelEmail: vi.fn(async () => ({ ok: true })) };
    const { pending } = scheduledSends(mailLogs, 'test-campaign', NOW);
    const summary = await cancelScheduled({ campaignId: 'test-campaign', pending, provider, store, mailLogs, sleep: async () => {} });

    expect(summary).toEqual({ cancelled: 2, cancelledUids: ['a', 'b'], failed: [], logFailure: null });
    expect(provider.cancelEmail.mock.calls.map(([id]) => id)).toEqual(['em-a', 'em-b']);
    expect(JSON.parse(store.data.get('maillog:zoom:a'))).toEqual({ older: { at: 0, to: 'a@example.com', id: 'x' } });
    expect(JSON.parse(store.data.get('maillog:zoom:b'))).toEqual({});
    // Out of the log means a later run would send to them again.
    expect(selectRecipients({ contacts: [{ uid: 'b', record: contact('b@example.com') }], optIns: new Set(['b']), optOuts: new Set(), mailLogs }, 'test-campaign').counts.recipients).toBe(1);
  });

  it('keeps going past one it cannot cancel, leaves that one logged, and retries a rate limit', async () => {
    const store = memoryStore();
    const mailLogs = logs();
    const sleep = vi.fn(async () => {});
    const provider = {
      cancelEmail: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, stop: 'fatal', status: 422, name: 'validation_error', message: 'already sent' })
        .mockResolvedValueOnce({ ok: false, retry: true, status: 429, name: 'rate_limit_exceeded', message: 'slow', retryAfterMs: 1000 })
        .mockResolvedValueOnce({ ok: true }),
    };
    const { pending } = scheduledSends(mailLogs, 'test-campaign', NOW);
    const summary = await cancelScheduled({ campaignId: 'test-campaign', pending, provider, store, mailLogs, sleep });

    expect(summary.cancelled).toBe(1);
    expect(summary.failed).toEqual([{ uid: 'a', id: 'em-a', name: 'validation_error', message: 'already sent' }]);
    expect(store.data.has('maillog:zoom:a')).toBe(false);
    expect(JSON.parse(store.data.get('maillog:zoom:b'))).toEqual({});
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it('says who was cancelled but is still logged when the log cannot be written', async () => {
    const store = memoryStore();
    store.putMany = vi.fn(async () => {
      throw new Error('kv down');
    });
    const mailLogs = logs();
    const { pending } = scheduledSends(mailLogs, 'test-campaign', NOW);
    const summary = await cancelScheduled({
      campaignId: 'test-campaign', pending, provider: { cancelEmail: async () => ({ ok: true }) }, store, mailLogs, sleep: async () => {},
    });
    expect(summary.logFailure).toEqual({ uids: ['a', 'b'], message: 'kv down' });
  });
});
