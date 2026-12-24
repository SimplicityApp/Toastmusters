import { RECONNECT_CAMPAIGN, ZOOM_MARKETPLACE_LISTING_URL, reconnectBannerActive } from '@toastmaster-timer/shared'
import { trackEvent } from '../utils/posthog'

const INK = 'pointer-events-none absolute text-red-500'
const STROKE = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.25, strokeLinecap: 'round', strokeLinejoin: 'round' }

/**
 * The homepage's reconnect note (#246): "Zoom sent you here? We updated the
 * app. Add it to Zoom again", drawn beside the hero's "Add to Zoom" with a line to
 * a ring around that button, which approves the app again just the same. It shows while
 * a Zoom scope update's campaign runs (packages/shared/reconnectCampaign.js):
 * from the day Zoom approves the update until a month after existing grants
 * lapse.
 *
 * It is for whoever Zoom sends to the homepage when their approval lapses. The
 * site cannot tell who that is: the tt_approved mark that sends some of them to
 * /reconnect is host-only, and absent in another browser, after cleared
 * cookies, or on www.toastmusters.com for a mark set on the old host. So it
 * shows to everyone, and is short enough for a first-time visitor to read past.
 * They clicked the app and got a website, so it says what happened, why, and what
 * to do, a line each. The longer why is on the reconnect page, linked under the
 * buttons.
 *
 * Wrap the button in it. On a wide screen the note stands to the button's left,
 * out of the flow; on a narrower one it sits above the button. Decided at render
 * from the clock, with no request: it is in the page from the first paint, so it
 * never pushes the hero down after load.
 *
 * `campaign` is for tests; the page passes nothing.
 */
export default function ReconnectBanner({ children, campaign = RECONNECT_CAMPAIGN }) {
  if (!reconnectBannerActive(Date.now(), campaign)) return children

  // The same install link as "Add to Zoom", from the build, so a dev build
  // approves the dev Zoom app. Zoom answers it with its approval screen, then
  // /oauth/redirect, which says "You're reconnected" to a marked browser.
  const approveUrl = import.meta.env.VITE_ZOOM_OAUTH_REDIRECT || ZOOM_MARKETPLACE_LISTING_URL
  const onClick = () =>
    trackEvent('cta_clicked', { cta: 'approve_in_zoom', location: 'reconnect_banner', page: '/', campaign: campaign.id })

  return (
    <div className="relative flex flex-col items-stretch">
      {/* Same tab, like the reconnect page's button: Zoom's approval screen
          comes back to "You're reconnected", with no stale homepage left
          behind in another tab. */}
      <a
        href={approveUrl}
        onClick={onClick}
        className="group mx-auto mb-8 block w-max text-center text-sm font-medium leading-snug text-red-600 min-[900px]:absolute min-[900px]:bottom-full min-[900px]:right-full min-[900px]:-mr-3 min-[900px]:mb-1"
      >
        Zoom sent you here?{' '}
        <br />
        We updated the app.{' '}
        <br />
        <span className="underline underline-offset-4 decoration-red-300 group-hover:decoration-red-600 transition-colors">Add it to Zoom again</span>
      </a>
      <span className="relative flex flex-1 flex-col *:flex-1">
        {/* From the note to the button: an arrow down to it, or where there is
            room beside it a line round to the ring drawn about it. */}
        <svg aria-hidden viewBox="0 0 14 22" className={`${INK} bottom-full left-1/2 mb-1 h-[22px] w-3.5 -translate-x-1/2 min-[900px]:hidden`} {...STROKE}>
          <path d="M8 1C5 7 6 14 7 20M2 14.5L7 20.5L12 14" />
        </svg>
        <svg aria-hidden viewBox="0 0 64 44" className={`${INK} right-full top-1/2 mr-2 hidden h-11 w-16 -translate-y-full min-[900px]:block`} {...STROKE}>
          <path d="M3 16C4 31 24 41 63 43" />
        </svg>
        <svg aria-hidden viewBox="0 0 175 78" className={`${INK} -left-2.5 -top-3.5 hidden h-[calc(100%+1.75rem)] w-[calc(100%+1.25rem)] min-[900px]:block`} preserveAspectRatio="none" {...STROKE}>
          <path vectorEffect="non-scaling-stroke" d="M36 8C12 14 2 26 2 41C2 63 40 76 90 76C140 76 173 62 173 38C173 15 134 2 86 2C58 2 34 6 18 15" />
        </svg>
        {children}
      </span>
    </div>
  )
}
