# Zoom App Release Notes

## Release Notes for User

**New: Pro for Toastmasters clubs (optional, paid).** One Pro subscription covers a club: the buyer and up to 3 other Zoom accounts that join with a club code. Pro adds the club's shared timing presets and branding on the timing cards and reports, every meeting saved to the club's archive, Best Speaker and other award polls, a chime or voice at each card change, reading an agenda from a photo or file with AI, the user's own card designs, and settings that follow the user between computers. Payment happens on Stripe's own page in the system browser. The timer itself stays free.

**New Zoom capabilities in this version:** `authorize` / `onAuthorized` (the in-client approval that lets the app save the user's Zoom email and name, with the `user:read:user` scope), and `sendMessageToChat` / `sendAppInvitationToAllParticipants` (posting a poll's voting link to the meeting chat, and inviting everyone into the app to vote). If any of these is not granted, the app falls back (a "Copy link" button for polls) and nothing breaks.

**New domain.** The app and its website move from timer.simple-tech.app to toastmusters.com: Home URL `https://zoom.timer.toastmusters.com`, website `https://www.toastmusters.com`. The old hosts stay served and redirect.

Test plan: https://github.com/SimplicityApp/Toastmusters/blob/master/docs/ZOOM_TEST_PLAN.md (use the development app; Stripe test card 4242 4242 4242 4242).

## Marketplace checklist for this submission

See [ZOOM_SUBMISSION_2026-12.md](./ZOOM_SUBMISSION_2026-12.md): every page to change, and the text to paste.

## Previous release: virtual foreground

Timer + Camera no longer fills your computer with saved backgrounds. Previously, while a speech was running, the app baked the count-up readout into the virtual background and pushed a new image every second — and the Zoom client saves every custom background it is handed to disk, so long meetings left thousands of one-second background files on the organizer's machine. The readout now travels on its own transparent virtual-foreground layer over your video, and the color background stays one of four fixed images. Nothing accumulates: the foreground layer replaces itself and is removed automatically when the meeting ends.

Reauthorizing grants the app the two new permissions this needs (set/remove virtual foreground). On clients that decline them, Timer + Camera shows the color signal without the count-up rather than falling back to the old disk-filling behavior.

If earlier versions already left timer backgrounds on your machine, remove them in Zoom under Settings → Background & effects (the app has no API to delete saved backgrounds on your behalf).

Test plan: https://github.com/SimplicityApp/Toastmusters/blob/master/docs/ZOOM_TEST_PLAN.md

### Marketplace checklist for that submission

Add these APIs under Features → Zoom App SDK → Add APIs before submitting, or every client will refuse them and the count-up will not show in Timer + Camera:

- `setVirtualForeground`
- `removeVirtualForeground`

### The release before

We've added automatic meeting detection to Toastmaster Timer. The app now receives Zoom webhook events when your meeting starts or ends, enabling future improvements like auto-start, session tracking, and smarter reporting. We've also added data compliance handling to properly manage your data if you ever uninstall the app.

Reauthorizing grants the app permission to receive these meeting lifecycle events. No additional personal data is collected — all timer data continues to be stored locally in your browser.
