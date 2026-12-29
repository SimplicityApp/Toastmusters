import crypto from 'node:crypto';
import { methodNotAllowed } from './http.js';
import { capturePostHogEvent } from './posthog.js';
import { EMAIL_UPDATES_WORDING } from '../packages/shared/emailUpdates.js';

/**
 * Opting out of announcement email, and the record of who was sent one.
 *
 * The owner emails the stored Zoom contacts (worker/contact.js) by hand with
 * `scripts/announce.mjs` (docs/EMAIL_ANNOUNCEMENTS.md). Every message carries a
 * link to /unsubscribe signed for one Zoom user. Two keys sit beside the
 * contact record, both in PROFILES and both deleted on uninstall with
 * everything else (worker/user-data.js):
 *
 *   optout:zoom:<uid>   →  { optedOutAt, reason?, own? }
 *     written only here (recordOptOut), when someone confirms the unsubscribe
 *     page, their mail client sends the one-click POST (RFC 8058) or they turn
 *     the switch off in the Zoom app (worker/email-updates.js), and with a
 *     `reason` when Resend reports a spam complaint or a dead address
 *     (worker/resend-webhook.js). Every later send reads these keys and skips
 *     the uid, and any other uid that shares its address. Turning the switch on
 *     again deletes the key, unless it has a `reason`.
 *
 *   maillog:zoom:<uid>  →  { <campaignId>: { at, to, id } }
 *     written only by the send command, after the provider accepted the
 *     message: when, to which address, and the provider's message id. Never a
 *     message body. It is also how a send stopped by a daily quota resumes.
 *
 * Two keys rather than fields of one: this endpoint and the send command each
 * write their own, so a send that read the old value can never write an
 * opt-out away.
 *
 * The link carries the uid and an HMAC of it under UNSUBSCRIBE_SIGNING_KEY, a
 * secret of its own (not SESSION_SIGNING_KEY): the owner needs a copy on the
 * machine that sends, and the session key must never leave Cloudflare. The
 * link has no expiry, because CASL wants it to work for at least 60 days after
 * a send and nobody gains from one that stops: rotating the key breaks every
 * link already sent.
 */

export const UNSUBSCRIBE_PATH = '/unsubscribe';
export const OPT_IN_PREFIX = 'optin:zoom:';
export const OPT_OUT_PREFIX = 'optout:zoom:';
export const MAIL_LOG_PREFIX = 'maillog:zoom:';

export const optInKey = (uid) => `${OPT_IN_PREFIX}${uid}`;
export const optOutKey = (uid) => `${OPT_OUT_PREFIX}${uid}`;

/**
 * The record of a yes that nobody pressed: email is on until the person turns
 * it off (owner, 2026-12-29). `default: true` and the wording id tell it from a
 * yes the person gave themselves.
 */
export const defaultOptIn = (now) => ({ optedInAt: now, wording: EMAIL_UPDATES_WORDING, default: true });

/**
 * Store the default yes for a user who has neither a yes nor an opt-out. Never
 * overwrites either, so a person who turned it off stays off. Rejects when KV does.
 *
 * @returns {Promise<boolean>} whether a record was written
 */
export async function ensureDefaultOptIn(store, uid, now = Date.now()) {
  const [optIn, optOut] = await Promise.all([store.get(optInKey(uid)), store.get(optOutKey(uid))]);
  if (optIn !== null || optOut !== null) return false;
  await store.put(optInKey(uid), JSON.stringify(defaultOptIn(now)));
  return true;
}
export const mailLogKey = (uid) => `${MAIL_LOG_PREFIX}${uid}`;

// What the signature covers: a purpose and a version, so the same key could
// never vouch for anything but an unsubscribe, and a new scheme can come in
// beside this one.
const SIGNED_PREFIX = 'unsubscribe:v1:';

// Zoom user ids are short URL-safe strings. Anything else is not a link we
// minted, and is refused before any HMAC or KV work.
const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Whether a link can be signed for this uid (the send command skips any other). */
export const isLinkableUid = (uid) => typeof uid === 'string' && UID_PATTERN.test(uid);

// The campaign a link came from, for the unsubscribe count per campaign in
// PostHog. Not signed and not needed: it only labels the event.
const CAMPAIGN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const UNSUBSCRIBED_EVENT = 'email_unsubscribed';

/**
 * The signature for one user's unsubscribe link.
 *
 * @param {string} secret - UNSUBSCRIBE_SIGNING_KEY
 * @param {string} uid - the Zoom user id
 * @returns {string} base64url HMAC-SHA256, 43 characters
 */
export function signUnsubscribe(secret, uid) {
  if (!secret) throw new Error('UNSUBSCRIBE_SIGNING_KEY is not set');
  if (!UID_PATTERN.test(String(uid ?? ''))) throw new Error(`Not a Zoom user id: ${uid}`);
  return crypto.createHmac('sha256', secret).update(`${SIGNED_PREFIX}${uid}`).digest('base64url');
}

/** Whether `signature` is the one signUnsubscribe gives this uid. Never throws. */
export function verifyUnsubscribe(secret, uid, signature) {
  if (!secret || typeof uid !== 'string' || typeof signature !== 'string') return false;
  if (!UID_PATTERN.test(uid) || !SIGNATURE_PATTERN.test(signature)) return false;
  const expected = signUnsubscribe(secret, uid);
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

/**
 * The link that goes in the message body and in its List-Unsubscribe header.
 *
 * @param {string} origin - the deployment's main site (ROOT_ORIGIN)
 * @param {string} secret - UNSUBSCRIBE_SIGNING_KEY
 * @param {string} uid
 * @param {string} [campaign] - the campaign id, to count unsubscribes per campaign
 */
export function unsubscribeUrl(origin, secret, uid, campaign) {
  const url = new URL(UNSUBSCRIBE_PATH, origin);
  url.searchParams.set('u', uid);
  url.searchParams.set('s', signUnsubscribe(secret, uid));
  if (typeof campaign === 'string' && CAMPAIGN_PATTERN.test(campaign)) url.searchParams.set('c', campaign);
  return url.toString();
}

/**
 * Record one user's opt-out: { optedOutAt, reason?, own? }. Idempotent: the
 * first time is kept, and a repeat spends no write.
 *
 * `reason` says Resend reported a bounce or a complaint. Once recorded it
 * stays, whichever came first, because a later yes in the app must not clear
 * it (worker/email-updates.js). `own` marks that the person also unsubscribed
 * themselves, so that is counted once too. Rejects when KV does.
 *
 * @param {string} [reason] - why, when it was not the person's own choice
 * @returns {Promise<{recorded: boolean, optedOutAt: number}>} recorded: whether this added anything
 */
export async function recordOptOut(store, uid, now = Date.now(), reason) {
  const existing = await store.get(optOutKey(uid), 'json');
  const known = existing && typeof existing.optedOutAt === 'number';
  // No reason on a record means it was the person's own.
  const own = known && (!existing.reason || existing.own === true);
  if (known && (reason ? existing.reason : own)) return { recorded: false, optedOutAt: existing.optedOutAt };

  const optedOutAt = known ? existing.optedOutAt : now;
  const reported = reason || (known && existing.reason);
  const record = reported ? { optedOutAt, reason: reported, ...(own || !reason ? { own: true } : {}) } : { optedOutAt };
  await store.put(optOutKey(uid), JSON.stringify(record));
  return { recorded: true, optedOutAt };
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
};

// Where the page sends anyone whose link does not work: the privacy policy
// names the address to write to, and promises the opt-out by email too.
const PRIVACY_PATH = '/privacy';

function page(title, body, status = 200) {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px 48px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; background: #f3f4f6; color: #111827; }
main { max-width: 520px; margin: 0 auto; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 20px; }
h1 { font-size: 20px; margin: 0 0 12px; }
p { line-height: 1.5; }
button { width: 100%; padding: 12px; font-size: 16px; font-weight: 600; color: #fff; background: #772432; border: 0; border-radius: 8px; cursor: pointer; }
.note { color: #6b7280; font-size: 13px; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`,
    { status, headers: PAGE_HEADERS }
  );
}

const writeToUs = `<p class="note">You can also stop these emails by replying to any of them, or by writing to the address in our <a href="${PRIVACY_PATH}">privacy policy</a>.</p>`;

const invalidPage = () =>
  page(
    'Unsubscribe link not recognised',
    `<h1>This unsubscribe link doesn't work</h1>
<p>It may have been cut short when it was copied. Open it again from the email, all of it.</p>
${writeToUs}`,
    400
  );

const unavailablePage = () =>
  page(
    'Unsubscribe unavailable',
    `<h1>We couldn't record that just now</h1>
<p>Nothing was changed. Please try the link again in a few minutes.</p>
${writeToUs}`,
    503
  );

const donePage = () =>
  page(
    "You're unsubscribed",
    `<h1>You're unsubscribed</h1>
<p>You won't get any more announcement emails from Toastmusters Timer. The app works exactly as before.</p>
<p class="note">Changed your mind? Write to the address in our <a href="${PRIVACY_PATH}">privacy policy</a>.</p>`
  );

// The form posts back to the very URL it was served from, so the signed
// query string travels with it and the CSP's form-action 'self' allows it.
const confirmPage = () =>
  page(
    'Unsubscribe from Toastmusters Timer emails',
    `<h1>Unsubscribe from Toastmusters Timer emails?</h1>
<p>You'll stop getting announcements about the app: new features, important changes and the occasional request for feedback. The app itself keeps working as before.</p>
<form method="post">
<button type="submit">Unsubscribe</button>
</form>
${writeToUs}`
  );

/**
 * GET / POST /unsubscribe?u=<uid>&s=<signature>
 *
 * GET shows a page with one button; it never records anything. Link checkers
 * in mail gateways open every link in a message, and an opt-out on GET would
 * unsubscribe people who never clicked. POST records the opt-out: the page's
 * button, and the one-click POST that mail clients send from the
 * List-Unsubscribe-Post header (RFC 8058), whose body is ignored.
 *
 * Answered where it lands: never redirected, since a redirect would drop the
 * one-click POST.
 *
 * @param {Request} request
 * @param {URL} url
 * @param {Object} env - PROFILES, UNSUBSCRIBE_SIGNING_KEY
 * @param {{now?: number}} [options]
 * @returns {Promise<Response>}
 */
export async function handleUnsubscribe(request, url, env, { now = Date.now(), ctx, fetchImpl } = {}) {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return methodNotAllowed();

  if (!env?.UNSUBSCRIBE_SIGNING_KEY || !env?.PROFILES) {
    console.error('Unsubscribe is not configured: UNSUBSCRIBE_SIGNING_KEY or PROFILES missing');
    return unavailablePage();
  }

  const uid = url.searchParams.get('u');
  const signature = url.searchParams.get('s');
  if (!verifyUnsubscribe(env.UNSUBSCRIBE_SIGNING_KEY, uid, signature)) return invalidPage();

  if (method === 'POST') {
    try {
      const { recorded } = await recordOptOut(env.PROFILES, uid, now);
      if (recorded) {
        console.log('Email opt-out recorded for', uid);
        // A mail client's one-click button posts this body (RFC 8058); our
        // own page's button posts none.
        const body = await request.text().catch(() => '');
        const campaign = url.searchParams.get('c');
        const capture = capturePostHogEvent(
          env,
          UNSUBSCRIBED_EVENT,
          {
            distinct_id: `zoom:${uid}`,
            method: body.includes('List-Unsubscribe=One-Click') ? 'one-click' : 'page',
            ...(campaign && CAMPAIGN_PATTERN.test(campaign) ? { campaign } : {}),
            $host: url.host,
          },
          fetchImpl ? { fetchImpl } : undefined
        );
        if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(capture);
        else await capture;
      }
      return donePage();
    } catch (error) {
      console.error('Failed to record email opt-out for', uid, error?.message || error);
      return unavailablePage();
    }
  }

  // Someone who already opted out sees that, not a button that does nothing.
  // A failed read only costs them the button.
  const existing = await env.PROFILES.get(optOutKey(uid)).catch(() => null);
  return existing ? donePage() : confirmPage();
}
