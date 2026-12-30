# Zoom Marketplace resubmission, December 2026

What the production app (`DsFHK5sNQs2_VFyeQky2sg`) needs before it can be
resubmitted, as read from the Marketplace on 2026-12-09, and the text to paste.
Companion to [ZOOM_LISTING_PRO.md](ZOOM_LISTING_PRO.md) (what Pro is and why each
scope is asked for) and [ZOOM_TEST_PLAN.md](ZOOM_TEST_PLAN.md) (what the reviewer runs).

## Where the review stands

- Status: **Functional review**, last updated Dec 07: "Please review and address
  the feedback provided by your reviewer."
- The Publish page lists one blocker: **Resolve App Review Notes (2)**. Two notes
  still have an Acknowledge button:
  - Dec 07, **UPDATE - Test Plan**: provide a step-by-step test plan for the new
    functionality, link it in the release notes, and make sure the
    **development** app's redirects and environment work, because the reviewer
    authorizes the development app.
  - Mar 10, **Security Review Completed - Update**: informational, from the
    first release.
- The 7 resolved notes date from the first review (January) and need nothing.

## State on 2026-12-10

Done in the Marketplace (both modes share Scopes, the SDK list, the domain allow
list and In-client OAuth; production edits go live on approval):

- Both review notes acknowledged.
- Scopes: `meeting:write:poll` and `meeting:read:list_poll_results` removed;
  `meeting:read:meeting` stays (Zoom ties it to the event subscription); new
  scope description.
- Zoom App SDK: 22 APIs + 8 events, exactly `USED_SDK_APIS` minus
  `getMeetingContext`.
- **In-client OAuth turned on.** It was off, so `authorize` never completed:
  on 2026-12-10 the dev app sent `contact_capture_prompted` and nothing
  followed. Without it the reviewer cannot see the in-client approval this
  release adds.
- Domain reasons rewritten; `www.timer-dev.simple-tech.app` added (Allowed).
- Event subscription URLs: production `https://www.toastmusters.com/api/zoom/webhook`
  (validated), development `https://www.timer-dev.toastmusters.com/api/zoom/webhook`
  (a meeting.started arrived there, 200).
- Technical Design: technology stack, architecture PDF, webhook signature Yes,
  at-rest text. App listing: short and long description, direct landing URL,
  Privacy / Terms / Support / Documentation on `www.toastmusters.com`.

Still to do before **Send Updates**:

- **Verify domains: toastmusters.com.** The submit form now asks for it. TXT
  record on the apex: `zoom-domain-verification=ZOOM_verify_9fbe1293c4d34d3bb468630e9abb0420`
  (Cloudflare DNS, `@`, TXT), then tick "I have added the TXT record" and Verify.
- Merge `dev` into `master`, so the test plan link shows this release's plan.
- Release notes for the reviewer: the text in section 3.
- Not yet proven in real Zoom: the in-client code exchange (PR #223) saving a
  contact. Run contact-capture CC-02 again now that In-client OAuth is on.

## 1. Before submitting: the dev environment the reviewer uses

The reviewer installs the **development** app, so dev must show this release.

| Item | State on 2026-12-09 | Needed |
|---|---|---|
| Pro flags on dev | `FLAGS_FORCE: "0"` in `wrangler.jsonc` `env.dev`: every Pro feature is dark | `FLAGS_FORCE: "1,new_look=0,polls_zoom=0"` on dev for the review period (Pro, polls, sounds, AI agenda and the in-client approval on; the new look stays opt-in, as in production; no native Zoom poll). Back to `"0"` after approval |
| Entitlement on dev | `ENTITLEMENT_ENFORCE: "1"` (set 2026-10-02, against the documented dev default) | `"0"` from 2026-12-10, as the test plan's Pro section says: every account gets the paid features without paying, and **Upgrade to Pro** and Checkout still work with the test card |
| Stripe on dev | Test mode | Keep. Card `4242 4242 4242 4242` |
| Dev Home URL | `https://zoom.timer-dev.toastmusters.com` (changed 2026-12-09; loads, signs in) | Done |
| In-Zoom code exchange (A1) | PR #223, merged to `dev` 2026-12-09 | Done. `env.dev` `ZOOM_APP_HOME_URL` also moved to `https://zoom.timer-dev.toastmusters.com` |
| Dev web host (`WEB_ORIGIN`) | Still `www.timer-dev.simple-tech.app`; links opened from Zoom stop at "Accessing Untrusted Web Site" | Add `www.timer-dev.simple-tech.app` to the **development** domain allow list, so those links open. Moving `WEB_ORIGIN` itself is step 2b of [TOASTMUSTERS_PATHS.md](TOASTMUSTERS_PATHS.md) (not built: it moves sign-in, Stripe returns and the install redirect together), so it waits until after the review |
| Dev event subscription URL | `https://www.timer-dev.simple-tech.app/api/zoom/webhook` (works) | `https://www.timer-dev.toastmusters.com/api/zoom/webhook`, as the test plan says (answers Zoom's URL check; same secret) |
| Test plan link | `https://www.toastmusters.com/test-plan`, built from `docs/ZOOM_TEST_PLAN.md` (this submission itself linked to the file on GitHub) | Merged to `master` and deployed before submitting, so the link in the release notes shows this version |

## 2. Marketplace changes (production app)

Already saved on 2026-12-09 (they go live when Zoom approves):
Home URL `https://zoom.timer.toastmusters.com`, OAuth redirect URL
`https://www.toastmusters.com/oauth/redirect`, Deauthorization URL
`https://www.toastmusters.com/api/zoom/webhook`, and the shared OAuth allow list
with both old and new hosts.

Still to do:

| Page | Now | Change to |
|---|---|---|
| Publish | 2 notes unacknowledged | Acknowledge both; reply on the Test Plan note (text below) |
| Scopes | `user:read:user`, `zoomapp:inmeeting`, **and** `meeting:read:meeting`, `meeting:write:poll`, `meeting:read:list_poll_results` | **Remove the two poll scopes** (`meeting:write:poll`, `meeting:read:list_poll_results`): the native "Create as Zoom poll" button was retired on 2026-11-28 ([ZOOM_LISTING_PRO.md](ZOOM_LISTING_PRO.md#not-submitted-the-native-zoom-poll)); a reviewer would look for it. `meeting:read:meeting` cannot be removed: Zoom ties it to the `meeting.started` / `meeting.ended` event subscription, so the description explains it. Replace the scope description (text below) |
| Surface → Zoom App SDK | 27 APIs + 9 events. Includes all new ones (`authorize`, `promptAuthorize`, `sendMessageToChat`, `sendAppInvitationToAllParticipants`, `onAuthorized`) | Untick what the app does not use: `getMeetingContext` (native poll, not submitted), `drawImage`, `clearImage`, `getUserMediaVideo`, `addVirtualBackground`, and the event `onParticipantChange` |
| Surface → Domain allow list | `zoom.timer.toastmusters.com` and `www.toastmusters.com` added, "requires review" | Keep; reason text below |
| Access → Event subscription | `meeting.started`, `meeting.ended` at `https://www.timer.simple-tech.app/api/zoom/webhook` | URL → `https://www.toastmusters.com/api/zoom/webhook` (answers Zoom's URL check; same secret) |
| Technical Design → Overview | "client-side … no custom backend or database … deployed on Vercel"; architecture PDF from the first release | Technology stack text below; upload `docs/zoom-review/architecture.pdf` |
| Technical Design → Security | Webhook signature question answered **No**; at-rest text says only the Zoom user ID is stored, no tokens, reports never leave the device | Webhook signature: **Yes** (`x-zm-signature` with the secret token, `worker/zoom-webhook.js`). At-rest text below |
| App listing → Short description | "…or accomodate any timing needs." | Text below (typo fixed) |
| App listing → Long description | The first release's text; no Pro | Text below (adds Pro and its pricing) |
| App listing → Direct landing URL | `https://www.timer.simple-tech.app/` | `https://www.toastmusters.com/` |
| App listing → Link & support | Privacy, Terms, Support, Documentation on `www.timer.simple-tech.app` (they 301) | `https://www.toastmusters.com/privacy`, `/terms-of-use`, `/support`, `/documentation` |
| Monetization (optional) | Empty | Leave empty: Pro is billed by our own Stripe account, not through Zoom |
| Release notes (submit dialog) | The previous release's | Text below, with the test plan link |

## 3. Text to paste

### Reply on the Test Plan note

> Thank you. The step-by-step test plan for this version is at
> https://www.toastmusters.com/test-plan
> and is linked in the release notes. Please test with the development app
> (client ID kgpoX2A6TY2BvdctzK9iw); its redirects and environment are set up for
> this review. Pro is switched on for every account on the development app,
> Stripe runs in test mode there (card 4242 4242 4242 4242), and no real money
> moves.

### Release notes

> **New: Pro for Toastmasters clubs (optional, paid).** One Pro subscription
> covers a club: the buyer and up to 3 other Zoom accounts that join with a club
> code. Pro adds the club's shared timing presets and branding on the timing
> cards and reports, every meeting saved to the club's archive, Best Speaker and
> other award polls, a chime or voice at each card change, reading an agenda
> from a photo or file with AI, the user's own card designs, and settings that
> follow the user between computers. Payment happens on Stripe's own page in
> the system browser. The timer itself stays free.
>
> **New Zoom capabilities in this version:** `authorize` / `onAuthorized` (the
> in-client approval that lets the app save the user's Zoom email and name,
> with the `user:read:user` scope), and `sendMessageToChat` /
> `sendAppInvitationToAllParticipants` (posting a poll's voting link to the
> meeting chat, and inviting everyone into the app to vote). If any of these is
> not granted, the app falls back (a "Copy link" button for polls) and nothing
> breaks.
>
> **New domain.** The app and its website move from timer.simple-tech.app to
> toastmusters.com: Home URL `https://zoom.timer.toastmusters.com`, website
> `https://www.toastmusters.com`. The old hosts stay served and redirect.
>
> Test plan: https://www.toastmusters.com/test-plan
> (use the development app; Stripe test card 4242 4242 4242 4242).

### Scope description (one field, 2,000 characters)

> user:read:user: we call GET /v2/users/me when a user signs in with Zoom on our
> website, adds the app from a browser, or approves the app inside the Zoom
> client. We read the Zoom user ID, email address, first name and last name, and
> no other field. The user ID gives the same person the same settings and plan
> on the web as in the Zoom app. The email address and name are stored against
> that user ID so we can email the user about the app (important changes, new
> features, occasional requests for feedback), with an opt-out in every email.
> They are stored in Cloudflare Workers KV (encrypted at rest), never shown to
> other users, not shared or sold, and deleted when the user removes the app and
> Zoom tells us not to keep their data. The access token is used for that one
> call and discarded; we do not store access or refresh tokens.
>
> meeting:read:meeting: Zoom requires it for our meeting.started and
> meeting.ended event subscription; we call no meeting API with it. From those
> two events we record the meeting ID, host ID and topic in our product
> analytics (PostHog) to count the meetings held by users who added the app.
> Nothing from them is shown to other users or shared.
>
> zoomapp:inmeeting: runs the timer app in the meeting's side panel. No data is
> read through this scope.

### Domain allow list: reason for the new entries

> zoom.timer.toastmusters.com: the app's new Home URL. The app moves from
> timer.simple-tech.app to toastmusters.com; the old host stays served.
> www.toastmusters.com: our website. The app opens its help, tutorials, Pro and
> support pages there in the system browser (openUrl).

### Technical Design → Technology stack

> Toastmasters Timer is a Zoom App (a React 18 single-page app built with Vite
> and Tailwind CSS) and a website, both served by one Cloudflare Worker that also
> runs the app's API, over TLS 1.2 or above.
>
> Zoom: the official @zoom/appssdk. config; setVirtualBackground,
> setVirtualForeground and the video-filter APIs to show the timing card on the
> user's video; getVideoState / setVideoState; getMeetingParticipants (to pick
> speaker names); getUserContext / getAppContext; openUrl; shareApp and
> appPopout; authorize / onAuthorized / promptAuthorize (in-client OAuth with
> PKCE); sendMessageToChat and sendAppInvitationToAllParticipants (meeting
> polls). Zoom REST API: GET /v2/users/me (user:read:user), and Zoom's
> data-compliance endpoint after an uninstall.
>
> Server (Cloudflare Workers): the encrypted x-zoom-app-context is decrypted
> with the client secret to identify the user, and the Worker issues its own
> HMAC-SHA256 session token (24 hours). Storage: Workers KV (synced settings,
> the Zoom email and name, club records, the club meeting archive), R2
> (uploaded card images), Durable Objects (club seat counts; meeting polls, for
> 24 hours at most). Zoom webhooks (meeting.started, meeting.ended,
> app_deauthorized) are verified with the x-zm-signature header.
>
> Payments: Stripe Checkout and the Stripe customer portal, hosted by Stripe in
> the system browser; card details never reach us; Stripe webhooks are verified
> by signature. AI agenda import: Cloudflare Workers AI (Gemma), falling back to
> OpenRouter's free models; the agenda is used for that one request and not
> stored. Analytics: PostHog, through our own proxy. New features are released
> behind feature flags.

### Technical Design → Security → data at rest (2,000 characters)

> Yes. On the device: agendas, timing rules, reports and card artwork are kept
> in the Zoom client's browser storage (localStorage, IndexedDB), protected by
> the operating system.
>
> On our infrastructure (Cloudflare; AES-256 at rest, TLS 1.2+ in transit),
> keyed by the Zoom user ID decrypted from x-zoom-app-context:
> - Pro: synced settings (timing rules, roles, agenda, display options) in
>   Workers KV and uploaded card images in R2.
> - The Zoom account email, first and last name (GET /v2/users/me,
>   user:read:user) in KV. No endpoint returns them; they are used only to email
>   the user about the app, with an opt-out in every email.
> - Pro clubs: the club record, members' Zoom user IDs and roles, the billing
>   email from Stripe Checkout, and the club's meeting archive (speaker names as
>   typed, roles, times, poll results) in KV.
> - A meeting poll's ballot and vote counts in a Durable Object, 24 hours at
>   most. Voters are kept only as one-way hashes; who voted for whom is not kept.
> - AI agenda import: the text or file goes to Cloudflare Workers AI (or
>   OpenRouter as a fallback) for that one request; it is not stored or logged.
>
> OAuth tokens: authorization codes are exchanged on the server; the access
> token is used for the one users/me call and discarded. We store no access or
> refresh tokens. Card numbers are entered on Stripe's pages and never reach us.
>
> Access control: server data is reachable only with a session token we mint
> (HMAC-SHA256, 24 hours) after decrypting Zoom's signed app context; one user's
> records cannot be read with another user's session.
>
> Deletion: when Zoom sends app_deauthorized with user_data_retention false, we
> delete the synced settings, card images and the email and name record, and
> confirm to Zoom's data-compliance API.

### App listing → Short description (150 characters)

> Automatically changes your Zoom virtual background (green/yellow/red) as a
> speech runs, for Toastmasters meetings or any timed agenda.

### App listing → Long description (2,000 characters)

> Toastmasters Timer runs the Timer role in your Toastmasters meeting. As a
> speaker talks, your Zoom video turns green, yellow and red at the times set
> for their role, so everyone sees where they stand without a word.
>
> Live: pick the speaker and their role, press Start. The card shows on your
> video in one of three ways: the card in place of your camera, your camera
> with a coloured frame and a running clock, or a full-screen stage you can
> share. Agenda: paste your agenda (an EasySpeak page or one speaker per line),
> reorder by dragging, and each speaker is ready with their role. Report: every
> speech with its time and whether it was in range, ready to copy or share.
>
> Built-in timing rules cover Ice Breaker (4-5-6), Standard Speech (5-6-7),
> Evaluation (2-2.5-3), Table Topics (1-1.5-2) and more, and you can add your
> own roles and times.
>
> The timer is free, with no account and no sign-in.
>
> Pro (optional, paid): one subscription for your whole club, shared with up to
> 3 other Zoom accounts through a club code. Your club's timing presets and
> branding follow each of them to every computer they sign in on, every meeting
> is saved to your club's archive and shareable as a branded report, and you
> get award polls (Best Speaker and more), a chime or voice at each card
> change, AI that reads an agenda from a photo or a file, your own card
> designs, and settings that follow you between computers. Monthly or yearly,
> billed by Stripe outside Zoom; prices are shown at checkout. Cancel any time.
>
> More at https://www.toastmusters.com

## 4. After approval (same day)

Nothing breaks at the moment of approval: production already serves
`zoom.timer.toastmusters.com`, PRs #223 and #226 exchange each in-Zoom code
with the host it was issued for, and the old host keeps serving `/oauth/*` and
`/api/*`. Zoom users' browser storage does start empty on the new Home URL
origin (agenda, own rules and roles, unsaved reports); Pro and club settings
come back from the server.

- Merge the cutover PR (branch `chore/zoom-home-url-cutover`) and release it
  to `master`: production `WEB_ORIGIN` → `https://www.toastmusters.com` and
  `ZOOM_APP_HOME_URL` → `https://zoom.timer.toastmusters.com` (step 2b), plus
  the install and help links that named the old host.
- If the production Workers Builds build sets `VITE_ZOOM_OAUTH_REDIRECT`,
  change its `redirect_uri` to `https://www.toastmusters.com/oauth/redirect`.
  The old value keeps working (it stays on the allow list), but it lands
  installs on the old host.
- Start the reauthorization campaign: set `approvedOn` in
  `packages/shared/reconnectCampaign.js` and fill in the campaign log
  ([ZOOM_SCOPE_UPDATE_RUNBOOK.md](ZOOM_SCOPE_UPDATE_RUNBOOK.md#on-the-day-zoom-approves-the-update)).
  The homepage banner goes up; existing grants lapse 90 days later.
- Check in a real meeting: the app loads from the new host, web sign-in, a
  Stripe return, the invite link and Manage club open with no warning, and an
  uninstall reaches the Worker (`zoom_app_uninstalled` in PostHog). Then run
  the Zoom-client specs the cutover PR marked stale against production.
- Turn Pro on in production only now: the listing that discloses Pro's pricing
  is approved.
- Dev back to `FLAGS_FORCE: "0"` (section 1).

Later: redirect the old web host's app routes (step 2b in
[TOASTMUSTERS_PATHS.md](TOASTMUSTERS_PATHS.md)); optionally move the Stripe
webhook to `www.toastmusters.com`; about 90 days on, 301
`zoom.timer.simple-tech.app` to the new Home URL and drop the old host from
the allow lists in a regular release.
