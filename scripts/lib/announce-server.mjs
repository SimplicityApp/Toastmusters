/**
 * The control page's server: the same steps as scripts/announce.mjs, behind a
 * small JSON API that only this machine can reach (scripts/announce-ui.mjs
 * listens on 127.0.0.1).
 *
 * Who may call it:
 * - Every /api/ call carries the token from the page's address, so another
 *   page open in the same browser can't drive it.
 * - The Host header must be this server's own address, so a site that points
 *   its own domain at 127.0.0.1 (DNS rebinding) can't either.
 * - Writes are JSON with a custom header, which a cross-site form can't send.
 *
 * Keys typed into the page live in this process only and are never sent back.
 * A send or a cancel reads the campaign from its saved file, so what goes out
 * is what is on disk, and needs the recipient count typed back, as the command
 * asks for it.
 */

import crypto from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { campaignProblems, cancelScheduled, loadAudience, parseScheduleTime, scheduledSends, sendAnnouncement, sendProblems } from './announce.mjs';
import { checkUnsubscribeLink, maskEmail, recordCancels, recordSends, renderAll, sampleMessage, stoppedAdvice, survey } from './announce-actions.mjs';
import { posthogRecorder } from './posthog-events.mjs';

const CAMPAIGN_FILE = /^[A-Za-z0-9_-]{1,64}\.json$/;
// How long a read of the contacts serves the page's counts and list. A send or
// a cancel always reads them again, so opt-outs are never older than that.
const AUDIENCE_TTL_MS = 2 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function sameSecret(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function send(res, status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(text);
}

async function readJson(req) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new HttpError(400, 'The body is not a JSON object.');
  }
}

/** A positive whole number, or Infinity for blank. */
function parseLimit(value) {
  if (value === undefined || value === null || value === '') return Infinity;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'The limit must be a whole number above 0, or blank for everyone.');
  return n;
}

/**
 * @param {Object} options
 * @param {'production'|'dev'} options.env
 * @param {string} options.origin - the deployment's ROOT_ORIGIN
 * @param {Object} options.store - listKeys / getMany / putMany (scripts/lib/wrangler-kv.mjs)
 * @param {string} options.campaignsDir - where the campaign JSON files live
 * @param {string} options.page - the page's HTML, with __NONCE__ where the script nonce goes
 * @param {(apiKey: string) => Object} options.providerFor - a sender (scripts/lib/resend.mjs)
 * @param {string} [options.token]
 * @param {{postalAddress?: string, signingKey?: string, apiKey?: string, posthogKey?: string}} [options.settings] - from the environment
 * @param {typeof fetch} [options.fetchImpl] - for the unsubscribe link check and PostHog
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {(line: string) => void} [options.log] - this terminal's record of what was done
 */
export function createAnnounceApp({
  env,
  origin,
  store,
  campaignsDir,
  page,
  providerFor,
  token = crypto.randomBytes(24).toString('base64url'),
  settings: initial = {},
  fetchImpl = fetch,
  now = Date.now,
  sleep,
  log = () => {},
}) {
  const settings = {
    postalAddress: initial.postalAddress ?? '',
    signingKey: initial.signingKey ?? '',
    apiKey: initial.apiKey ?? '',
    posthogKey: initial.posthogKey ?? '',
  };
  const recorder = () => posthogRecorder({ apiKey: settings.posthogKey, host: new URL(origin).host, environment: env, fetchImpl });
  let busy = false;
  let cached = null; // { audience, readAt, tookMs }

  async function readAudience(fresh) {
    if (!fresh && cached && now() - cached.readAt < AUDIENCE_TTL_MS) return cached;
    const started = Date.now();
    const audience = await loadAudience(store);
    cached = { audience, readAt: now(), tookMs: Date.now() - started };
    return cached;
  }

  const campaignPath = (file) => {
    if (!CAMPAIGN_FILE.test(String(file ?? ''))) throw new HttpError(400, 'A campaign file name is letters, digits, "-" or "_", ending in .json.');
    return join(campaignsDir, file);
  };
  const readCampaign = (file) => {
    const path = campaignPath(file);
    if (!existsSync(path)) throw new HttpError(404, `No campaign ${file}.`);
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw new HttpError(422, `${file} is not valid JSON.`);
    }
  };
  const listCampaigns = () =>
    readdirSync(campaignsDir)
      .filter((name) => CAMPAIGN_FILE.test(name))
      .sort();
  const publicSettings = () => ({
    postalAddress: settings.postalAddress,
    hasSigningKey: Boolean(settings.signingKey),
    hasApiKey: Boolean(settings.apiKey),
    hasPosthogKey: Boolean(settings.posthogKey),
  });

  /** One send or cancel at a time: a second click waits for nothing, it is refused. */
  async function exclusively(work) {
    if (busy) throw new HttpError(409, 'Another send or cancel is still running.');
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  function scheduledView(scheduled) {
    return {
      pending: scheduled.pending.length,
      past: scheduled.past,
      times: [...new Set(scheduled.pending.map((p) => p.scheduledFor))].sort(),
    };
  }

  const routes = {
    'GET /api/state': () => ({
      env,
      origin,
      campaigns: listCampaigns(),
      settings: publicSettings(),
      busy,
    }),

    'GET /api/campaign': (_body, url) => {
      const file = url.searchParams.get('file');
      const campaign = readCampaign(file);
      return { file, campaign, problems: campaignProblems(campaign) };
    },

    'PUT /api/campaign': (body, url) => {
      const file = url.searchParams.get('file');
      const path = campaignPath(file);
      if (!body.campaign || typeof body.campaign !== 'object' || Array.isArray(body.campaign)) {
        throw new HttpError(400, 'Nothing to save.');
      }
      if (body.create && existsSync(path)) throw new HttpError(409, `${file} already exists.`);
      writeFileSync(path, `${JSON.stringify(body.campaign, null, 2)}\n`);
      log(`Saved ${file}`);
      return { file, problems: campaignProblems(body.campaign), campaigns: listCampaigns() };
    },

    'POST /api/preview': (body) => {
      const problems = campaignProblems(body.campaign);
      if (problems.length) return { problems, message: null };
      return { problems, message: sampleMessage(body.campaign, { origin, ...settings }) };
    },

    'POST /api/settings': (body) => {
      for (const [field, name] of [
        ['postalAddress', 'postalAddress'],
        ['signingKey', 'signingKey'],
        ['apiKey', 'apiKey'],
        ['posthogKey', 'posthogKey'],
      ]) {
        if (typeof body[field] === 'string') settings[name] = body[field].trim();
      }
      return { settings: publicSettings() };
    },

    'POST /api/check-link': async () => {
      if (!settings.signingKey) return { ok: false, message: 'Enter the unsubscribe signing key first.' };
      return checkUnsubscribeLink(origin, settings.signingKey, fetchImpl);
    },

    'POST /api/audience': async (body) => {
      const campaign = readCampaign(body.file);
      const problems = campaignProblems(campaign);
      if (problems.length) throw new HttpError(422, 'Fix the campaign first.', { problems });
      const only = typeof body.only === 'string' && body.only.trim() ? body.only.trim() : undefined;
      const read = await readAudience(body.fresh === true);
      const result = await survey(store, campaign, { only, limit: parseLimit(body.limit), now: now(), audience: read.audience });
      return {
        readAt: read.readAt,
        tookMs: read.tookMs,
        // Full addresses: this page is the owner's, on this machine only.
        contacts: only ? undefined : result.rows,
        counts: result.counts,
        thisRun: result.thisRun.length,
        batches: result.batches,
        selected: only ? result.thisRun.map((r) => ({ uid: r.uid, email: maskEmail(r.email) })) : undefined,
        // What a send would refuse, so the page says so before asking for the count.
        blockers: sendProblems(campaign, settings),
        scheduled: scheduledView(result.scheduled),
      };
    },

    'POST /api/send': (body) =>
      exclusively(async () => {
        const campaign = readCampaign(body.file);
        const problems = campaignProblems(campaign);
        if (problems.length) throw new HttpError(422, 'Fix the campaign first.', { problems });
        const blockers = sendProblems(campaign, settings);
        if (settings.signingKey) {
          const check = await checkUnsubscribeLink(origin, settings.signingKey, fetchImpl);
          if (!check.ok) blockers.push(`Unsubscribe links would not work: ${check.message}.`);
        }
        if (blockers.length) throw new HttpError(422, 'This send would be refused.', { blockers });

        let scheduledAt;
        if (body.at) {
          const parsed = parseScheduleTime(body.at, now());
          if (parsed.problem) throw new HttpError(400, parsed.problem);
          scheduledAt = parsed.iso;
        }
        const only = typeof body.only === 'string' && body.only.trim() ? body.only.trim() : undefined;
        const { audience, thisRun } = await survey(store, campaign, { only, limit: parseLimit(body.limit), now: now() });
        if (!thisRun.length) throw new HttpError(400, only ? `No contact matches ${only}, or it was already sent this campaign.` : 'Nobody to send to.');
        if (Number(body.expectCount) !== thisRun.length) {
          throw new HttpError(409, `Type ${thisRun.length} to confirm.`, { count: thisRun.length });
        }

        const messages = renderAll(campaign, thisRun, { origin, ...settings });
        const lines = [];
        const print = (line) => {
          lines.push(line);
          log(line);
        };
        log(`${scheduledAt ? `Scheduling for ${scheduledAt}` : 'Sending'} ${campaign.id} to ${thisRun.length} ${env} contact(s)`);
        const summary = await sendAnnouncement({
          recipients: thisRun,
          campaign,
          provider: providerFor(settings.apiKey),
          store,
          mailLogs: audience.mailLogs,
          scheduledAt,
          render: (recipient) => messages.get(recipient.uid),
          onBatch: recordSends(recorder(), { campaign, scheduledAt, test: Boolean(only), print }),
          print,
          now,
          ...(sleep ? { sleep } : {}),
        });
        cached = null;
        return { summary, scheduledAt: scheduledAt ?? null, lines, advice: summary.stopped ? stoppedAdvice(summary) : '' };
      }),

    // What a cancel would call back. Not through survey: calling a send back
    // must work even when its segment's list is gone.
    'POST /api/scheduled': async (body) => {
      const { audience } = await readAudience(true);
      return scheduledView(scheduledSends(audience.mailLogs, readCampaign(body.file).id, now()));
    },

    'POST /api/cancel': (body) =>
      exclusively(async () => {
        const campaign = readCampaign(body.file);
        if (!settings.apiKey) throw new HttpError(422, 'Enter the Resend API key first.', { blockers: ['RESEND_API_KEY is not set.'] });
        const audience = await loadAudience(store);
        const scheduled = scheduledSends(audience.mailLogs, campaign.id, now());
        if (!scheduled.pending.length) throw new HttpError(400, 'Nothing scheduled is waiting to go out.');
        if (Number(body.expectCount) !== scheduled.pending.length) {
          throw new HttpError(409, `Type ${scheduled.pending.length} to confirm.`, { count: scheduled.pending.length });
        }
        const lines = [];
        const print = (line) => {
          lines.push(line);
          log(line);
        };
        log(`Cancelling ${scheduled.pending.length} scheduled email(s) of ${campaign.id} on ${env}`);
        const summary = await cancelScheduled({
          campaignId: campaign.id,
          pending: scheduled.pending,
          provider: providerFor(settings.apiKey),
          store,
          mailLogs: audience.mailLogs,
          print,
          ...(sleep ? { sleep } : {}),
        });
        await recordCancels(recorder(), { campaign, uids: summary.cancelledUids, print });
        log(`Cancelled ${summary.cancelled}`);
        cached = null;
        return { summary, lines };
      }),
  };

  function pageResponse(res) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ');
    send(res, 200, page.replaceAll('__NONCE__', nonce), { 'Content-Security-Policy': csp, 'X-Frame-Options': 'DENY' });
  }

  async function handler(req, res) {
    try {
      const port = req.socket.localPort;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) {
        throw new HttpError(403, 'This page only answers on its own address.');
      }
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/') return pageResponse(res);
      if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found.');
      if (!sameSecret(req.headers['x-announce-token'], token)) {
        throw new HttpError(403, 'Open the page from the address the command printed.');
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) throw new HttpError(404, 'Not found.');
      const body = req.method === 'GET' ? {} : await readJson(req);
      return send(res, 200, await route(body, url));
    } catch (error) {
      if (error instanceof HttpError) return send(res, error.status, { message: error.message, ...error.extra });
      log(`Error: ${error?.message || error}`);
      return send(res, 500, { message: error?.message || String(error) });
    }
  }

  return { handler, token };
}
