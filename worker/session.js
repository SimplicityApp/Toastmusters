import { decryptAppContext } from './zoom-context.js';
import { mintSessionToken } from './session-token.js';
import { resolveAccess } from './entitlements.js';
import { resolveFlags } from './flags.js';
import { memberClub } from './club-admin.js';
import { readContactKnown } from './contact.js';
import { readEmailUpdates } from './email-updates.js';

/**
 * POST /api/zoom/session — turn Zoom's app context into an identity.
 *
 * The only place a Zoom uid is ever established. Two ingress paths land here
 * because neither covers every load on its own:
 *
 *  - `context` in the body, from the SDK's getAppContext(). Works on any load,
 *    including popouts and client-side navigation.
 *  - the `X-Zoom-App-Context` header, which Zoom sets on the document request
 *    and the Worker sees for free. Needs no SDK capability and no Marketplace
 *    change, so it keeps working on clients that refuse getAppContext.
 *
 * Never 4xx for an unknown user. "We don't know who this is" is the normal
 * state for a guest, for local development, and for any client that gave us
 * nothing — the app is built to run anonymously, and an error status here would
 * turn routine operation into something the client has to treat as a failure.
 */

/**
 * Per-user, and therefore never cacheable. The edge would otherwise be free to
 * hand one person's uid and token to the next caller of the same URL.
 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  });
}

/**
 * Read the context the client sent, if it sent one. A missing or unparseable
 * body is not an error: the header path deliberately posts nothing.
 *
 * @returns {Promise<string|null>}
 */
async function readContextFromBody(request) {
  try {
    const body = await request.json();
    const context = body?.context;
    return typeof context === 'string' && context ? context : null;
  } catch {
    return null;
  }
}

/**
 * Every branch carries `flags`, the release flags for this caller (see
 * worker/flags.js). This is one of the two places they are resolved, once per
 * app load; nothing that polls resolves them again.
 *
 * @param {Request} request
 * @param {Object} env - Worker env (ZOOM_CLIENT_SECRET, SESSION_SIGNING_KEY,
 *   FLAGS_FORCE, POSTHOG_API_KEY, ANNOUNCE_POSTAL_ADDRESS)
 * @param {Object} [ctx] - lets the flag answer be cached at the edge
 * @returns {Promise<Response>}
 */
export async function handleZoomSession(request, env, ctx) {
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const context = (await readContextFromBody(request)) || request.headers.get('x-zoom-app-context');
  const payload = decryptAppContext(context, env.ZOOM_CLIENT_SECRET);

  if (!payload) {
    // Either nothing was sent, or what was sent could not be trusted. The
    // client stays anonymous; `isGuest` stays false because we genuinely do not
    // know whether this is a guest or a client that simply told us nothing.
    // Flags still come back: the environment-wide answer, with no uid to target.
    return json({ identified: false, isGuest: false, flags: await resolveFlags(env, {}, ctx) });
  }

  // A successful decrypt with no uid is Zoom telling us this is a guest: they
  // are signed out, and no amount of retrying will produce an identity.
  if (!payload.uid) {
    return json({ identified: false, isGuest: true, flags: await resolveFlags(env, {}, ctx) });
  }

  // Minting is best-effort on purpose. Identity is useful for analytics even
  // before SESSION_SIGNING_KEY exists, so a missing signing key costs the sync
  // features and nothing else — which lets identity ship ahead of storage.
  const token = mintSessionToken(payload.uid, env.SESSION_SIGNING_KEY);

  // None of these throws, and none needs another, so none waits.
  const [entitlement, flags, contactKnown, emailUpdates] = await Promise.all([
    // Combined with the club this account is in, found from the uid alone, so
    // club Pro follows the account to every computer on its first paint.
    memberClub(env, payload.uid).then((membership) =>
      resolveAccess(env, { uid: payload.uid, clubId: membership?.clubId ?? null, club: membership?.club ?? null })
    ),
    resolveFlags(env, { uid: payload.uid }, ctx),
    readContactKnown(env, payload.uid),
    readEmailUpdates(env, payload.uid),
  ]);

  return json({
    identified: true,
    isGuest: false,
    uid: payload.uid,
    meetingId: payload.mid,
    contextType: payload.typ,
    token,
    // What this user may use, resolved here so the app knows on its first
    // paint whether to offer sync or the upgrade path. Never throws.
    entitlement,
    // Which unreleased features this user can see. Targeted by uid, so a
    // single account can be switched on in production.
    flags,
    // Whether we already hold this user's Zoom email and name
    // (worker/contact.js). Only the yes/no: the record itself never leaves
    // the Worker. Lets the app stop asking Zoom once any door has saved it.
    contactKnown,
    // Whether to ask this user about email updates, or what they answered
    // (worker/email-updates.js). Null: nothing to offer. Never the address.
    emailUpdates,
  });
}
