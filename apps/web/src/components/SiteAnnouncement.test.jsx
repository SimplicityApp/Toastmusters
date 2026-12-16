import { fireEvent, render, screen } from '@testing-library/react'
import { ANNOUNCEMENTS_DISMISSED_KEY, resetFlagsForTests, setFlags } from '@toastmaster-timer/shared'
import SiteAnnouncement from './SiteAnnouncement'
import { trackEvent } from '../utils/posthog'

const banner = () => screen.queryByTestId('announcement-banner')

const webNote = { id: 'web-note', lead: 'Heads up:', text: 'Something for the website.', surfaces: ['web'] }
const zoomOnly = { id: 'zoom-note', text: 'Only in Zoom.' }
const gated = { id: 'gated', text: 'With pro.', surfaces: ['web'], when: ({ flags }) => flags.pro === true }
const linked = { id: 'linked', text: 'Elsewhere.', surfaces: ['web'], link: { label: 'Read it', url: 'https://example.org/post' } }

beforeEach(() => {
  resetFlagsForTests()
  trackEvent.mockClear()
})

describe('SiteAnnouncement', () => {
  it('shows the website\'s announcement and leaves the Zoom app\'s alone', () => {
    render(<SiteAnnouncement announcements={[zoomOnly, webNote]} />)
    expect(banner()).toHaveAttribute('data-announcement-id', 'web-note')
    expect(banner()).toHaveTextContent('Heads up: Something for the website.')
    expect(trackEvent).toHaveBeenCalledWith('announcement_shown', { surface: 'web', announcement_id: 'web-note' })
  })

  it('renders nothing when nothing applies', () => {
    render(<SiteAnnouncement announcements={[zoomOnly]} />)
    expect(banner()).toBeNull()
  })

  it('waits for the flags before a gated one', () => {
    render(<SiteAnnouncement announcements={[gated]} />)
    expect(banner()).toBeNull()
  })

  it('shows a gated one once the flags say so', () => {
    setFlags({ pro: true })
    render(<SiteAnnouncement announcements={[gated]} />)
    expect(banner()).toHaveAttribute('data-announcement-id', 'gated')
  })

  it('remembers a close in this browser', () => {
    render(<SiteAnnouncement announcements={[webNote]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(banner()).toBeNull()
    expect(JSON.parse(localStorage.getItem(ANNOUNCEMENTS_DISMISSED_KEY))).toEqual(['web-note'])
    expect(trackEvent).toHaveBeenCalledWith('announcement_dismissed', { surface: 'web', announcement_id: 'web-note' })
  })

  it('opens a link to another site in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      render(<SiteAnnouncement announcements={[linked]} />)
      fireEvent.click(screen.getByRole('button', { name: 'Read it' }))
      expect(open).toHaveBeenCalledWith('https://example.org/post', '_blank', 'noopener,noreferrer')
      expect(trackEvent).toHaveBeenCalledWith('announcement_link_opened', { surface: 'web', announcement_id: 'linked' })
    } finally {
      open.mockRestore()
    }
  })
})
