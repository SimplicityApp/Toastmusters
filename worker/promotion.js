import { PROMOTION, isPromotionLive } from '../packages/shared/promotion.js';
import { readSession } from './auth.js';
import { flagEnabled } from './flags.js';
import { json, methodNotAllowed } from './http.js';

/**
 * GET /api/promotion — what the static Pro page (apps/web/public/pro.html,
 * through pro-offer.js) says about buying Pro.
 *
 *   { pro: boolean, promotion: { id, lead, text, terms } | null }
 *
 * `pro` is the release flag for this visitor (signed in through the web
 * cookie, or anonymous): the page shows how to buy only once it is on. The
 * promotion is there only while `pro` is on and PROMOTION
 * (packages/shared/promotion.js) is live: terms set, inside its dates. Until
 * then its placeholder copy never leaves the Worker.
 *
 * The React apps bundle PROMOTION and read the flags they already have; only
 * the static page needs this.
 *
 * @param {Request} request
 * @param {Object} env
 * @param {Object} [ctx] - lets the flag answer be cached at the edge
 * @param {{promotion?: Object, now?: number}} [deps] - for tests
 */
export async function handlePromotion(request, env, ctx, { promotion = PROMOTION, now = Date.now() } = {}) {
  if (request.method !== 'GET') return methodNotAllowed();
  const session = readSession(request, env);
  const pro = await flagEnabled(env, 'pro', { uid: session?.uid ?? null }, ctx);
  const live = pro && isPromotionLive(promotion, now);
  return json({
    pro,
    promotion: live
      ? { id: promotion.id, lead: promotion.lead ?? null, text: promotion.text, terms: promotion.terms ?? null }
      : null,
  });
}
