# Zoom Marketplace listing — Pro plan update

Submit together with the `user:read:user` scope (web sign-in, and saving each
user's Zoom email and name), the `authorize` / `onAuthorized` SDK APIs, and the
`sendMessageToChat` / `sendAppInvitationToAllParticipants` SDK APIs that meeting
polls use. One re-review. The operator steps are in [Before submitting](#before-submitting).

Do **not** submit the meeting poll scopes (`meeting:read:meeting`,
`meeting:write:poll`, `meeting:read:list_poll_results`) or the
`getMeetingContext` SDK API. They belong to the native Zoom poll, which no
longer has a button (see [Not submitted](#not-submitted-the-native-zoom-poll)).

## Pricing disclosure (listing → Pricing)

Free plan: the full timer — speech timing, agenda, roles, reports, timing
cards on your video, virtual backgrounds. No account, no sign-in.

Pro plan (paid, per Zoom user, monthly or yearly, billed by Stripe outside
Zoom): one Pro account for a whole Toastmasters club, shared with up to 3 other
Zoom accounts through a club code. The club's shared timing presets follow each of
those accounts to every computer it signs in on; the club's name, logo and colour render
on the timing cards and on the timing report; every meeting is saved to the
club's archive and can be shared as a branded image or link. The buyer's own
timing rules, roles, agenda and display options also follow them between
computers, and their custom card artwork is backed up. Cancel any time. Prices
at checkout.

## Description paragraph to add

Superseded for the December 2026 submission by the full long description in
[ZOOM_SUBMISSION_2026-12.md](ZOOM_SUBMISSION_2026-12.md#app-listing--long-description-2000-characters).

> **Pro (optional):** One Pro account for your whole club. Share a short club
> code with up to 3 other Zoom accounts: your club's timing presets and branding
> follow each of them to every computer they sign in on, and every meeting is
> saved to your club's archive and shareable in one tap. Your own setup also follows you between
> computers, in Zoom and at www.toastmusters.com. The timer itself stays free.

## Scopes / capabilities to declare and justify

The Marketplace "Scope description" field holds one text for every scope
(2,000 characters). Submit the `user:read:user` justification below plus
`zoomapp:inmeeting` ("runs the timer app in the meeting's side panel; no data
is read through this scope").

- `getAppContext` — recognise a returning user (already granted).
- `user:read:user` — read the user's own Zoom profile (`GET /v2/users/me`) at
  three moments: after "Sign in with Zoom" on the website, after the app is
  added or re-added from a browser, and when the app asks Zoom for an
  authorization code inside the client. Justification text:

  > We use this scope to read the signed-in user's Zoom user ID, email address,
  > first name and last name. The user ID gives the same person the same
  > settings and plan on our website as in the Zoom app. The email address and
  > name are stored against that user ID so we can email the user about the
  > app: important changes, new features and occasional requests for feedback.
  > Every such email includes an opt-out. We read no other profile field, we
  > never show these details to other users, we do not share or sell them, and
  > we delete them when the user removes the app and Zoom tells us not to keep
  > their data. We do not store Zoom access or refresh tokens.

- `authorize` (Zoom Apps SDK) — ask Zoom, from inside the client, for an OAuth
  authorization code with PKCE. It is silent for a user who has already
  approved the app's scopes, and shows Zoom's own consent screen to one who has
  not. The app hands the code to our server, which exchanges it, checks that it
  belongs to the same Zoom user as the app session, and saves that user's email
  and name as above. It runs only while no speech is being timed. A user who
  skips Zoom's screen never sees it unprompted again: they are offered the same
  approval through a dismissible in-app card, at most once a week. A save that
  fails is retried after a week, not on every open.
- `onAuthorized` (Zoom Apps SDK) — receive the authorization code that
  `authorize` produces. Events whose `state` this page did not send are ignored.

### Meeting polls (#80)

Two SDK APIs, both optional, both used only from a button on the **POLL** tab,
which is behind the `polls` flag. Granting them shows nothing new until that
flag is on.

- `sendMessageToChat` (Zoom Apps SDK) — when the user presses **Open poll**,
  post one message with the poll's voting link to the meeting chat, as that
  user. Nothing is read from the chat. If the client refuses, the app offers
  **Copy link** instead.
- `sendAppInvitationToAllParticipants` (Zoom Apps SDK) — **Invite everyone**:
  Zoom's own invitation, which Zoom first asks the user to allow, opens the app
  for the other participants so they can vote in it. The invitation carries no
  data; the invited app finds the open poll itself.

### Not submitted: the native Zoom poll

The native Zoom poll (#80 part B, `POST /api/polls/zoom`, behind `polls_zoom`)
lost its **Create as Zoom poll** button on 2026-11-28 (see `polls_zoom` in
[FEATURE_FLAGS.md](./FEATURE_FLAGS.md#the-flags)). Nothing in the app reaches
it, so leave its three scopes, the `meeting.ended` event subscription and the
`getMeetingContext` SDK API out of the submission. `config()` still asks for
`getMeetingContext`; the client refuses it, as it does any optional API the
Marketplace app lacks, and nothing changes. If the button comes back, submit
these with the justifications below.

- `meeting:read:meeting` — `GET /v2/meetings/{meetingId}` once, to check that
  the meeting is scheduled (Zoom polls do not work in instant meetings) and to
  read its UUID, kept until the results are fetched, 24 hours at most.
- `meeting:write:poll` — `POST /v2/meetings/{meetingId}/polls`: one
  single-choice question per award (for example Best Speaker), with the
  meeting's speakers as answers. Nothing from the response is stored.
- `meeting:read:list_poll_results` — `GET /v2/past_meetings/{uuid}/polls`
  about 5 minutes after `meeting.ended` (retried at +15 and +60 minutes). Only
  the number of votes per answer is kept; who voted for whom is discarded. The
  counts go to the host's meeting report and, for a club on Pro, the club's
  archive (Cloudflare KV, encrypted at rest).
- **Tokens:** the host's refresh token is stored encrypted (AES-256-GCM, key
  derived with HKDF, the poll id as associated data) in that poll's Durable
  Object, and deleted once the results are fetched, after 24 hours at the
  latest, or on `app_deauthorized`. Access tokens are never stored. This is the
  one exception to "we do not store Zoom access or refresh tokens" above.

## What is stored, for the data-handling questionnaire

Previous versions of this document said "No email or profile data is stored".
That is **no longer true**, and the change has to be declared:

- **A billing email address is stored** for anyone who buys Pro. It is the
  address the buyer enters on Stripe's own checkout page, saved against their
  Stripe customer id so the club's admin console can be reached by a mailed
  sign-in link after the officer who bought it has moved on. It is kept
  separately from the Zoom account email below and is not used for marketing.
- **The Zoom account email, first name and last name are stored** for every
  user who adds or re-adds the app from a browser, approves the app's
  `authorize` request inside the client, or signs in on the website. They are
  read from `GET /v2/users/me` under `user:read:user` and stored in Cloudflare
  KV under `contact:zoom:<uid>` as `{ email, firstName, lastName, updatedAt }`.
  The purpose is emailing the user about the app, with an opt-out in every
  email. No endpoint returns the record; the app learns only whether one
  exists. An empty or invalid email from Zoom is never stored over a good one.
  When Zoom sends `app_deauthorized` with `user_data_retention: "false"`, the
  record is deleted together with the synced settings and card artwork.
- **Timing reports are stored server-side** for a club that has Pro: speaker
  name as typed by the timer, role, duration and any comment, in the club's own
  archive. Free devices keep reports on the device only, exactly as before.
- **A meeting poll is stored for at most 24 hours, its result longer on a Pro
  club.** Opening a poll (Pro, `polls` flag) sends its ballot to our server:
  the award names and the speakers' names, which may have been picked from the
  meeting's participant list. The poll's Durable Object keeps the ballot, the
  vote counts, one-way hashes of the meeting id and the owner's Zoom user id,
  and for each voter only a hash keyed to that poll (of their Zoom user id, or
  of a random device token for a guest or a vote on the web link), so nobody
  votes twice. Who voted for whom is not kept. Anyone with the poll's link sees
  the names. The poll is deleted when it expires, 24 hours after it opens at the
  latest. On a device in a Pro club, closing the poll also saves its result
  (names, counts, winners) to the club's archive in Cloudflare KV
  (`poll:<clubId>:<meetingId>:<pollId>`), kept with the club's timing reports,
  and a shared report link shows the winners.
- Still unchanged: the Zoom user id is an opaque identifier, participant names
  read from a meeting are used in the app and reach our servers only as a
  speaker's name on a Pro club's report or a poll's ballot, and card numbers are
  never seen by us.

The privacy policy (`apps/zoom-app/public/privacy.html`) must carry all of
these, meeting polls included, before the poll APIs are submitted.

## Links Zoom asks for

- Privacy policy: https://www.timer.simple-tech.app/privacy (updated Dec 7, 2026 — meeting polls, and participant names on a poll's ballot or a Pro club's report; Dec 1, 2026 — AI agenda import; Oct 4, 2026 — Zoom account email and name, email opt-out, deletion on uninstall; Sep 27, 2026 — billing email, club records, club report archive)
- Terms of use with billing and refunds: https://www.timer.simple-tech.app/terms-of-use
- Support: https://www.timer.simple-tech.app/support

These URLs, and the privacy and support URLs in
`apps/zoom-app/public/manifest.json`, now 301 to
`https://www.toastmusters.com/privacy`, `/terms-of-use` and `/support`
(issue #98; see [Step 2a in TOASTMUSTERS_PATHS.md](./TOASTMUSTERS_PATHS.md#step-2a-public-pages-built)).
A browser, and a reviewer, follows the redirect, so the listing needs no
change in the Marketplace and the old links keep working. Leave them as they
are until the `toastmusters.com` domain allow-list review is approved; updating
the listing to the `www.toastmusters.com` URLs is then optional. The in-client
"lost access" help link (`ZOOM_RECONNECT_HELP_URL`) also keeps its old-host
URL for the same reason: `zoomSdk.openUrl` opens only allow-listed domains, and
the system browser follows the 301 after it has left Zoom. The Zoom app itself
(`zoom.timer.simple-tech.app`) and the install landing
(`https://www.timer.simple-tech.app/oauth/redirect`) do not move.

## Test instructions for the reviewer

1. Open the app in a meeting. The footer shows **Upgrade**.
2. Upgrade → Monthly opens Stripe Checkout in the system browser (test mode
   on the dev app: card 4242 4242 4242 4242).
3. Back in Zoom the footer flips to **Pro** within a minute; **Pro** →
   **Manage billing** opens the Stripe portal to cancel.
4. Nothing that was in the free timer is behind the paywall. Pro adds club-level
   features on top: shared presets, club branding on cards and reports, and the
   club archive.
5. To see the club layer without paying, ask us for a test club code and enter it
   under **Upgrade → "Already on Pro with your club?"**, signed in to Zoom with the
   app approved. The club then follows that Zoom account to any computer it signs
   in on. Signed out, the panel asks to sign in to Zoom first; in guest mode it
   offers Approve and sends the code once approved.
6. To see the `authorize` request, open the app with an account that has added
   it but has not yet approved the updated scopes, and leave the timer idle for
   a few seconds. Zoom's consent screen opens. Close it without approving (or
   leave it for two minutes): at the next idle moment a card titled **Stay in touch with Toastmusters Timer**
   appears at the bottom of the app, with **Approve in Zoom** and **Not now**.
   Starting a speech hides it. Approving saves the contact, and the app does
   not ask again.
7. To see the poll APIs, join the meeting from a second Zoom account too. On
   the Pro account (step 2 or 5), time two or three speeches with names, open
   the **POLL** tab and press **Open poll**: the voting link appears in the
   meeting chat (`sendMessageToChat`). Press **Invite everyone**, then **Allow**
   in Zoom's prompt: the second account gets Zoom's invitation to open the app
   and can vote in it (`sendAppInvitationToAllParticipants`).

## Before submitting

Operator steps. None of them changes the app's code.

1. **Add the APIs.** In the Marketplace, on both the dev and the production
   app, **Features → Zoom App SDK → Add APIs**: add `authorize`,
   `onAuthorized`, `sendMessageToChat` and `sendAppInvitationToAllParticipants`.
   Not `getMeetingContext`. Until Zoom grants them, `isApiAvailable()` is false
   for each, the app never asks for authorization, and the POLL tab falls back
   to Copy link and Zoom's Share button (see "Zoom capabilities: approved but
   dark" in [FEATURE_FLAGS.md](./FEATURE_FLAGS.md)).
2. **Check the Home URL.** The Worker exchanges an in-client code with
   `ZOOM_APP_HOME_URL` as the `redirect_uri`, and Zoom requires it to be the
   app's Home URL exactly, on the OAuth allow list. `wrangler.jsonc` sets it to
   `https://zoom.timer.simple-tech.app` (production) and
   `https://zoom.timer-dev.simple-tech.app` (`env.dev`). If either Marketplace
   app uses a different Home URL, change the variable, not the Marketplace.
   If the exchange still answers 400 on dev, the PKCE method is the next
   suspect: `PKCE_METHOD` in `apps/zoom-app/src/utils/zoomSdk.js` is `'plain'`
   (Zoom's docs) and switches to `'S256'` in one line.
3. **Create the `contact_capture` flag in PostHog.** The in-client path is
   behind the `contact_capture` release flag (`FLAG_FALLBACKS` in
   `worker/flags.js`, fallback `false`). Until the flag exists in PostHog,
   production never asks. On dev it follows `FLAGS_FORCE` (step 5). Create it
   as a boolean flag with exactly that key, target yourself
   first, then widen, as in
   [FEATURE_FLAGS.md](./FEATURE_FLAGS.md#turning-a-flag-on-for-yourself-in-production).
   The browser doors (install/re-add and web sign-in) are not flagged and save
   the contact as soon as the scope is granted.
4. **Ship the privacy policy first.** The updated `privacy.html` must be live
   before the scope update is approved, because the install door saves the
   contact the moment Zoom starts returning it. Check that it also has the
   meeting-poll entry from
   [What is stored](#what-is-stored-for-the-data-handling-questionnaire).
5. **Turn the flags on for the review.** The reviewer steps run on the dev app
   (step 2's test card) and need `pro`, `contact_capture` and `polls`. Dev's
   `FLAGS_FORCE` is `"0"`, which turns every flag off: set it to `"1"` in
   `env.dev.vars` and commit that to `dev`. Workers Builds redeploys dev from
   the branch on every push, so a local `cf:deploy:dev` alone would be undone.
   Set it back once Zoom approves. Production is unaffected; there each feature
   waits for its PostHog flag.
6. **Submit the scope update** with the justification above and the release
   notes below. Existing users keep their current grant for 90 days and then
   re-authorize; the in-client `authorize` request reaches most of them before
   that.
7. **Release notes for users** (the "Release Notes for User" field, which Zoom
   emails to subscribers). The longer text in
   [ZOOM_SCOPE_UPDATE_RUNBOOK.md](./ZOOM_SCOPE_UPDATE_RUNBOOK.md#before-submitting)
   adds what to do when Zoom asks to approve the app again (#246):

   > Toastmusters Timer now asks Zoom for your email address and name, so we
   > can email you about important changes, new features and the occasional
   > request for feedback. Every email has an opt-out, and the details are
   > deleted if you remove the app and choose not to let us keep your data.
   > The timer itself is unchanged.

The in-client funnel is measured in PostHog with `contact_capture_prompted`,
`contact_capture_skipped`, `contact_capture_saved` (with `late: true` when the
code arrived after the 2-minute wait) and `contact_capture_dismissed` (the
card's **Not now** or close button). Each carries `source: auto | card`.
Operators read saved records with
`npx wrangler kv key list --binding PROFILES --prefix contact:zoom:` (add
`--env dev --remote` for dev).
