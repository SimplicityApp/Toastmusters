import { Link } from 'react-router-dom'
import {
  RECONNECT_CAMPAIGN,
  RECONNECT_SOURCE,
  ZOOM_MARKETPLACE_LISTING_URL,
  reconnectBannerActive,
} from '@toastmaster-timer/shared'
import { trackEvent } from '../utils/posthog'

/**
 * The homepage's reconnect banner (#246), shown while a Zoom scope update's
 * campaign runs (packages/shared/reconnectCampaign.js): from the day Zoom
 * approves the update until a month after existing grants lapse.
 *
 * It is for whoever Zoom sends to the homepage when their approval lapses. The
 * site cannot tell who that is: the tt_approved mark that sends some of them to
 * /reconnect is host-only, and absent in another browser, after cleared
 * cookies, or on www.toastmusters.com for a mark set on the old host. So the
 * banner shows to everyone, and every line has to be true for a first-time
 * visitor too, who can simply read past it.
 *
 * Decided at render from the clock, with no request: it is in the page from
 * the first paint, so it never pushes the hero down after load.
 *
 * `campaign` is for tests; the page passes nothing.
 */

const BTN = 'inline-flex items-center justify-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:bg-stone-700 transition-colors'
const LINK = 'text-sm font-medium text-ink underline underline-offset-4 decoration-stone-300 hover:decoration-ink transition-colors'

export default function ReconnectBanner({ campaign = RECONNECT_CAMPAIGN }) {
  if (!reconnectBannerActive(Date.now(), campaign)) return null

  // The homepage's install link, from the build, so a dev build approves the
  // dev Zoom app. Zoom answers it with its approval screen, then
  // /oauth/redirect, which says "You're reconnected" to a marked browser.
  const approveUrl = import.meta.env.VITE_ZOOM_OAUTH_REDIRECT || ZOOM_MARKETPLACE_LISTING_URL
  const track = (cta) => () =>
    trackEvent('cta_clicked', { cta, location: 'reconnect_banner', page: '/', campaign: campaign.id })

  return (
    <aside
      aria-labelledby="reconnect-banner-title"
      className="mx-auto mb-10 max-w-2xl rounded-3xl border border-amber-200 bg-amber-50 px-5 py-4 text-left shadow-sm sm:px-6"
    >
      <h2 id="reconnect-banner-title" className="font-display text-lg font-bold text-ink">
        Already use Toastmusters Timer in Zoom?
      </h2>
      <p className="mt-1 text-[15px] leading-relaxed text-stone-700">
        If Zoom sent you here instead of opening the timer, approve our update once, then go back to
        your meeting. Your agendas, roles and reports are safe.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        {/* Same tab, like the reconnect page's button: Zoom's approval screen
            comes back to "You're reconnected", with no stale homepage left
            behind in another tab. */}
        <a href={approveUrl} onClick={track('approve_in_zoom')} className={BTN}>
          Approve in Zoom
        </a>
        <Link to={`/reconnect?source=${RECONNECT_SOURCE.HOMEPAGE_BANNER}`} onClick={track('reconnect')} className={LINK}>
          Why is Zoom asking?
        </Link>
      </div>
    </aside>
  )
}
