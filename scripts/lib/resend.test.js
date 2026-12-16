import { describe, it, expect, vi } from 'vitest';
import { RESEND_BATCH_URL, resendSender, toResendEmail } from './resend.mjs';

const message = {
  from: 'Toastmusters Timer <hello@updates.example.com>',
  to: 'one@example.com',
  replyTo: 'owner@example.com',
  subject: 'News',
  html: '<p>Hi</p>',
  text: 'Hi',
  headers: { 'List-Unsubscribe': '<https://x/unsubscribe>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  tags: [{ name: 'campaign', value: 'c' }],
};

const reply = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('toResendEmail', () => {
  it("speaks Resend's field names: a list for `to`, snake_case reply_to, the unsubscribe headers kept", () => {
    expect(toResendEmail(message)).toEqual({
      from: message.from,
      to: ['one@example.com'],
      reply_to: 'owner@example.com',
      subject: 'News',
      html: '<p>Hi</p>',
      text: 'Hi',
      headers: message.headers,
      tags: [{ name: 'campaign', value: 'c' }],
    });
  });
});

describe('resendSender', () => {
  it('posts the batch with the key and the idempotency key, and returns the ids in order', async () => {
    const fetchImpl = vi.fn(async () => reply(200, { data: [{ id: 'a' }, { id: 'b' }] }));
    const result = await resendSender({ apiKey: 're_test', fetchImpl }).sendBatch([message, { ...message, to: 'two@example.com' }], { idempotencyKey: 'c/abc' });

    expect(result).toEqual({ ok: true, ids: ['a', 'b'] });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(RESEND_BATCH_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_test', 'Idempotency-Key': 'c/abc', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body).map((m) => m.to)).toEqual([['one@example.com'], ['two@example.com']]);
  });

  it('stops for the day on a quota', async () => {
    const fetchImpl = vi.fn(async () => reply(429, { statusCode: 429, name: 'daily_quota_exceeded', message: 'You have reached your daily email quota' }));
    expect(await resendSender({ apiKey: 'k', fetchImpl }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({
      ok: false,
      stop: 'quota',
      status: 429,
      name: 'daily_quota_exceeded',
    });
  });

  it('asks for a retry on a rate limit, honouring retry-after, on a 5xx, and on a lost connection', async () => {
    const limited = vi.fn(async () => reply(429, { name: 'rate_limit_exceeded', message: 'Too many requests' }, { 'retry-after': '2' }));
    expect(await resendSender({ apiKey: 'k', fetchImpl: limited }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({ retry: true, retryAfterMs: 2000 });

    const down = vi.fn(async () => reply(503, undefined));
    expect(await resendSender({ apiKey: 'k', fetchImpl: down }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({ retry: true, name: 'http_503' });

    const lost = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await resendSender({ apiKey: 'k', fetchImpl: lost }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({ retry: true, name: 'network_error' });

    const inFlight = vi.fn(async () => reply(409, { name: 'concurrent_idempotent_requests', message: 'in progress' }));
    expect(await resendSender({ apiKey: 'k', fetchImpl: inFlight }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({ retry: true });
  });

  it('stops on anything else: an unverified domain, a bad key, a changed batch under the same key', async () => {
    for (const [status, name] of [
      [403, 'validation_error'],
      [401, 'validation_error'],
      [409, 'invalid_idempotent_request'],
    ]) {
      const fetchImpl = vi.fn(async () => reply(status, { name, message: 'no' }));
      expect(await resendSender({ apiKey: 'k', fetchImpl }).sendBatch([message], { idempotencyKey: 'k' })).toMatchObject({ ok: false, stop: 'fatal', status, name });
    }
  });
});
