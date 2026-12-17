import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import Banner from '@toastmaster-timer/ui/AnnouncementBanner'
import {
  ANNOUNCEMENTS,
  areFlagsKnown,
  dismissAnnouncement,
  getFlags,
  pickAnnouncement,
  subscribeFlags,
} from '@toastmaster-timer/shared'
import { trackEvent } from '../utils/posthog'

/** The site's own hosts: a link to one of them stays on this deployment (dev, prod). */
const SITE_HOSTS = new Set(['www.toastmusters.com', 'toastmusters.com'])

/**
 * Where a click on the announcement's link goes. A page of this site opens here,
 * on this host, so dev links to dev; anything else opens in a new tab.
 */
function openLink(url) {
  let target
  try {
    target = new URL(url, window.location.origin)
  } catch {
    return
  }
  if (target.origin === window.location.origin || SITE_HOSTS.has(target.hostname)) {
    window.location.assign(`${target.pathname}${target.search}${target.hash}`)
  } else {
    window.open(target.toString(), '_blank', 'noopener,noreferrer')
  }
}

/**
 * The website's announcement: whichever entry in ANNOUNCEMENTS
 * (packages/shared/announcements.js) applies to the `web` surface now. The
 * Zoom app's twin is apps/zoom-app/src/components/AnnouncementBanner.jsx; the
 * banner itself is shared (packages/ui).
 *
 * Shown on the landing page, the account page and the web timer's panel (see
 * App.jsx and TimerApp.jsx). Renders nothing when no announcement applies, so
 * a page is unchanged until one does. A close is remembered per browser.
 *
 * @param {{announcements?: ReadonlyArray<Object>}} props - a list for tests;
 *   the site uses the shipped one
 */
export default function SiteAnnouncement({ announcements = ANNOUNCEMENTS }) {
  const flags = useSyncExternalStore(subscribeFlags, getFlags, getFlags)
  const flagsKnown = useSyncExternalStore(subscribeFlags, areFlagsKnown, areFlagsKnown)
  // Bumped by a close so the memo below asks again; the answer itself lives in
  // localStorage.
  const [dismissals, setDismissals] = useState(0)
  const [closedHere, setClosedHere] = useState(null)

  const announcement = useMemo(
    () => pickAnnouncement({ surface: 'web', flags, flagsKnown, announcements }),
    [flags, flagsKnown, announcements, dismissals],
  )
  const id = announcement?.id ?? null

  useEffect(() => {
    if (id) trackEvent('announcement_shown', { surface: 'web', announcement_id: id })
  }, [id])

  // Storage that refuses the write still hides it until the page reloads.
  if (!announcement || announcement.id === closedHere) return null

  const handleDismiss = () => {
    dismissAnnouncement(announcement.id)
    trackEvent('announcement_dismissed', { surface: 'web', announcement_id: announcement.id })
    setClosedHere(announcement.id)
    setDismissals((count) => count + 1)
  }

  const handleLink = announcement.link?.url
    ? () => {
        trackEvent('announcement_link_opened', { surface: 'web', announcement_id: announcement.id })
        openLink(announcement.link.url)
      }
    : undefined

  return (
    <Banner
      id={announcement.id}
      lead={announcement.lead}
      text={announcement.text}
      tone={announcement.tone}
      linkLabel={announcement.link?.label}
      onLink={handleLink}
      onDismiss={handleDismiss}
    />
  )
}
