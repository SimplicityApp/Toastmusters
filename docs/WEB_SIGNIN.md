# Sign in with Zoom (web app)

The Zoom app never shows a sign-in: Zoom hands it an encrypted app context and
the Worker reads the user's `uid` from that. A plain browser has no such
context, so the web app at `/timer/app` signs in **with Zoom** (OAuth). The Worker
exchanges the code, reads the same Zoom user id, and mints the same kind of
session token into an HttpOnly cookie. One identity, two doors: a Pro plan
bought inside Zoom is Pro on the web with nothing to link.

## Flow

```
/api/auth/zoom/start?returnTo=/timer/app
  → signed state (nonce, purpose, returnTo, 1-hour expiry) + tt_oauth nonce cookie (same hour)
  → 302 https://zoom.us/oauth/authorize?...&redirect_uri=<WEB_ORIGIN>/oauth/redirect&state=…
Zoom consent → 302 /oauth/redirect?code=…&state=…
  Worker: state verified + nonce cookie matches → POST zoom.us/oauth/token
        → GET api.zoom.us/v2/users/me → id
        → save email + name under contact:zoom:<id> (best-effort, worker/contact.js)
        → 30-day session token
        → Set-Cookie tt_session (HttpOnly; Secure; SameSite=Lax; host-only)
        → 302 <WEB_ORIGIN>/timer/app
/api/me re-issues the cookie when it is older than a day (sliding session).
POST /api/auth/logout clears it.
```

`/oauth/redirect` is shared with the Marketplace **Add** (install) flow, which
sends no `state`. Only a request carrying a state the Worker signed is treated
as a sign-in; everything else ends on the SPA's install-success page.
A session is never set without a valid state and matching nonce cookie.

A state the Worker signed for a sign-in but that has expired is still a
sign-in: it goes back to its `returnTo` (sanitized, read only after the
signature checks out) with `?signin=failed&reason=expired`, never to the
install page, and never signs in or spends the code. Zoom's consent screen can
sit open: on 2026-12-20 the owner clicked Allow five hours after starting and
landed on the install page, signed out, with nothing said. The state lived ten
minutes then; it lives an hour now. The limit adds little security, since the
state works only with its HttpOnly, host-only nonce cookie and anyone can start
a fresh sign-in at any time, and an hour covers a consent screen left open
through a meeting. The page offers **Sign in with Zoom**, which usually goes
straight through because Zoom keeps the Allow.

An install or re-add that arrives with a `code` and no `state` is answered at
once with a `302` to `/oauth/redirect?welcome=new`, or `?welcome=back` when the
request already carried the `tt_approved` cookie, and that response sets the
cookie (`worker/reconnect.js`):

```
tt_approved=1; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax   (host-only, one year)
```

It means "this browser has added the app from our site before". The page shows
"You're reconnected" for `?welcome=back` and the install-success page for
anything else. Web sign-in never sets it. The redirect also drops Zoom's
one-time code from the address bar before the page loads.

The Worker also reads the cookie on a bare `/`: a marked browser gets a `302`
to `/reconnect` (`Cache-Control: no-store`), because that is where Zoom drops a
user whose approval lapsed. Any query string (`/?home`, `?utm_…`), any other
path, an unmarked browser and the `zoom.` host get what they got before.

In `ctx.waitUntil` the Worker spends that code, read from the original request
(`captureInstallContact` in `worker/contact.js`, redirect URI
`url.origin + /oauth/redirect`), only to call `users/me` and save the contact
record described below. No session is minted from it, which is why it needs no
state: a forged code can only save its own owner's details under their own uid.
The success page's URL no longer carries the code, so a reload does not re-send
it; a code spent twice anyway fails harmlessly.

## What must be true in the Zoom Marketplace app

1. **Redirect URL** `https://www.timer.simple-tech.app/oauth/redirect` (prod)
   and `https://www.timer-dev.simple-tech.app/oauth/redirect` (dev) — already
   registered for the install flow. Must equal `WEB_ORIGIN + /oauth/redirect`.
2. **Scope** for `GET /v2/users/me`: `user:read:user` (granular) — or
   `user:read` on a classic-scope app. Without it the callback fails with
   `reason=scope_not_granted` and nobody can sign in on the web (see
   [Why a sign-in failed](#why-a-sign-in-failed)). The same scope is what
   returns the user's email and name, which the Worker saves (see below).

   Adding a scope does not cut existing users off at once: Zoom keeps their
   current authorization working for 90 days, then the refresh token expires
   and they re-consent (see `ZOOM_AUTH_AND_REDIRECTS.md`). Dev testers should
   re-run the authorize URL in `docs/ZOOM_TEST_PLAN.md` right away so the new
   scope is exercised. Add it once, together with the listing update for Pro,
   and submit for re-review in one go.
3. Confirm once, on dev, that `users/me.id` equals the `uid` the app context
   carries (sign in on the web, then compare the PostHog person id with the
   one the Zoom app reports). Both are documented as the Zoom user id.

## Why a sign-in failed

The Worker cannot render a page, so every failure after the state check is a
302 back to `returnTo` with `?signin=failed&reason=<key>`. The web app turns the
key into copy (`apps/web/src/utils/signinFailure.js`); an unknown key shows the
generic "Sign-in did not finish" line.

Every failure notice offers **Sign in again** (`SignInFailureActions`;
**Sign in with Zoom** after `expired` and the Zoom app's `handoff_expired`,
where nothing went wrong). It
restarts `/api/auth/zoom/start` with the current page as `returnTo`, minus
`signin` and `reason`. The Worker also strips those two params from `returnTo`
on success, so a retry that works never lands back on the old failure, even
from a link that carried them (the header's sign-in link uses
`pathname + search`). A retry that fails again overwrites both params with the
new reason.

`scope_not_granted` gets two more links, both opening in a new tab so the retry
stays one click away (constants in `packages/shared/appLinks.js`):

- **Manage in Zoom** (`ZOOM_MANAGE_APPS_URL`): the user's added apps in the
  Zoom App Marketplace (**Manage → Added Apps**). "Sign in again" normally
  fixes a missing scope, because Zoom shows its consent screen again when the
  requested permissions changed. If Zoom quietly reuses the old grant instead,
  removing and re-adding the app here forces a fresh consent. Zoom documents
  that page only by its menu path, so the URL is the one confirmed in a browser;
  re-check it when Zoom redesigns the Marketplace.
- **Why does Zoom ask?** (`ZOOM_SIGNIN_PERMISSION_HELP_URL`): the
  `#zoom-permission` section of the support page
  (`apps/zoom-app/public/support.html`). It says what the permission shows us,
  why sign-in needs it, and how to grant it, for users who declined on purpose.

| `reason` | Cause |
|---|---|
| `expired` | The state we signed expired before Zoom sent the browser back (more than an hour); checked before the nonce cookie, which expires with it. The button says **Sign in with Zoom** |
| `handoff_expired` | Not from this callback: the Zoom app's one-time sign-in link (`/api/auth/handoff`, `worker/auth-handoff.js`) was spent, older than a minute, or not ours. The button says **Sign in with Zoom** |
| `state_mismatch` | The `tt_oauth` nonce cookie is missing or differs (another sign-in in a later tab, other host) |
| `denied` | The user declined Zoom's consent screen (`error=access_denied`) |
| `no_code` | Zoom came back with no `code` for any other reason |
| `not_configured` | `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` missing |
| `exchange` | The token exchange failed, or returned no access token |
| `scope_not_granted` | `/users/me` failed **because the user-read permission is missing** |
| `profile` | `/users/me` failed for any other reason (bad or expired token, outage), or answered without an `id` |
| `session` | The session token could not be minted |
| `network` | Anything threw (network, unparseable response) |

`scope_not_granted` is told apart from `profile` by either of two signals, and
neither one ever blocks a sign-in whose `/users/me` call succeeds:

- **The granted scopes.** The token response's `scope` is a string that names
  none of `user:read:user`, `user:read:user:admin`, `user:read` or
  `user:read:admin`. An absent `scope` is "unknown", not "missing": one report
  says it can lag a Marketplace change.
- **Zoom's error.** `code: 4711`, or a message containing "does not contain
  scope" (Zoom has also been seen sending that message with `code: 104`). A bad
  or expired token is `401` with `code: 124` and stays `profile`.

The answer Zoom really gives a scope-less token is not documented, so the
Worker logs it: `wrangler tail` shows
`Zoom users/me failed: <status> <code|-> <token-scope,error-code|no-scope-signal>`.
The token is never logged.

### Server-side events

Every callback that gets past the state check (that is, every `failed(reason)`
and every success) records exactly one outcome to PostHog from the Worker, so
the two counts together are every sign-in that reached Zoom's callback. An ad
blocker cannot hide these.

| Event | When | Properties |
|---|---|---|
| `web_signin_succeeded` | A session was minted | — |
| `web_signin_failed` | Any `failed(reason)` | `reason`, plus `zoom_status` (and `zoom_code` from `/users/me`) when a Zoom call failed, and `age_seconds` (time since the start) for `expired` |
| `zoom_scope_not_granted` | `reason=scope_not_granted`, in addition to `web_signin_failed` | `zoom_status`, `zoom_code`, `scope_signal: token_scope \| error_code \| both` |

- Every event carries `surface: 'web'` and `$process_person_profile: false`:
  they are counters and never create a PostHog person.
- `distinct_id` is `zoom:<uid>` on success (the id the clients identify as) and
  `signin:<nonce>` on failure, one per attempt, since a failure never learns
  the Zoom id.
- The capture runs under `ctx.waitUntil`, so the redirect never waits on
  PostHog, and a capture failure is logged and swallowed. With no
  `POSTHOG_API_KEY` nothing is sent. The helper is `worker/posthog.js`, shared
  with the Zoom webhook.

### Browser events

The server counts outcomes; only the browser can follow one person from a
failure to a later success, because a failed sign-in never learns the Zoom id.
`SignInFailureActions` records these through `trackEvent`, each with `reason`
(the raw query value, so an unknown reason is still reported as sent) and
`surface: 'banner' | 'account'`:

| Event | When |
|---|---|
| `signin_failure_shown` | A failure notice is on screen (fires once, when the actions mount) |
| `signin_retry_clicked` | **Sign in again** (or **Sign in with Zoom**) clicked, on any failure |
| `zoom_manage_app_clicked` | **Manage in Zoom** clicked (`scope_not_granted` only) |
| `signin_help_clicked` | **Why does Zoom ask?** clicked (`scope_not_granted` only) |

The global strip skips `/account`, so only one surface fires on any page.
Recovery needs no extra plumbing: the anonymous browser person that saw the
failure is merged into `zoom:<uid>` when the next successful sign-in calls
`identifyUser` (`apps/web/src/utils/webIdentity.js`). "Recovered" is
`signin_failure_shown` with `reason=scope_not_granted` followed by a sign-in
within 24 hours.

## Hosts

The cookie is host-only and the redirect URI is fixed, so sign-in always lands
on `WEB_ORIGIN` (the canonical web host) whichever host the user started from.

That is also why **`/api/auth/zoom/start` redirects to `WEB_ORIGIN` when it is
reached on any other host**. The Worker serves several (the apex of each domain,
and `timer-dev.toastmusters.com` alongside `timer-dev.simple-tech.app`), and the
start route runs ahead of the apex→www redirect in `worker/index.js`. Without the
hand-off, a sign-in begun anywhere else set its `tt_oauth` nonce cookie on *that*
host, the callback on `WEB_ORIGIN` never received it, and the flow failed with
`reason=state_mismatch` — silently, on any page but `/account`. Local http is
exempt, because `wrangler dev` rewrites the Host header to the first configured
route.
When the domain migration makes `timer.toastmusters.com` canonical, change
`WEB_ORIGIN` in `wrangler.jsonc` and add that redirect URL in the Marketplace.

## Security notes

- Confidential client, server-side exchange: PKCE is not needed; signed state
  plus nonce cookie is the binding.
- Cookie requests pass CSRF checks in `worker/auth.js` `readSession`:
  `Sec-Fetch-Site` must be same-origin/none when present, and mutating requests
  with an `Origin` must match the host. Bearer requests skip these (no ambient
  credential).
- Zoom access/refresh tokens are never stored. Nothing calls Zoom on the
  user's behalf after sign-in.
- Session tokens carry only `uid`, `iat`, `exp`. No email, no name.
- The sign-in does store the user's Zoom email and name, outside the session:
  between `users/me` and the session mint, the callback awaits
  `saveZoomContact`, which writes `{ email, firstName, lastName, updatedAt }`
  to `contact:zoom:<uid>` in `PROFILES`. It merges field by field, never
  replaces a stored email with an empty or invalid one, and skips the write
  when nothing changed. It runs inside its own `.catch`, so a missing binding
  or a KV error is logged and the sign-in still succeeds. No endpoint returns
  the record (the Zoom app learns only `contactKnown` from
  `/api/zoom/session`), and it is deleted when the user uninstalls with "don't
  retain data". The same record is filled by the install door above and by
  the Zoom app's in-client `authorize` (`POST /api/zoom/contact`).

## Testing on dev

1. Deploy dev, open `https://www.timer-dev.simple-tech.app/timer/app`, click
   **Sign in with Zoom** in the top bar, allow.
2. You land back on `/timer/app`; the top bar shows **Account** (or **Pro**).
   PostHog now shows the person `zoom:<uid>` with `surface: web`, and one
   `web_signin_succeeded` event from the Worker. `wrangler tail --env dev`
   shows no `Zoom users/me failed` line.
   `npx wrangler kv key get --binding PROFILES --env dev --remote 'contact:zoom:<uid>'`
   shows your Zoom email and name. Signing in again leaves `updatedAt` as it was.
3. Change a timing rule; `wrangler tail --env dev` shows `PUT /api/profile`
   (200 if Pro or unenforced, 402 otherwise). Open the Zoom app on dev: the rule
   is there.
4. `/account`: plan, Manage billing, Sign out. `?signin=failed&reason=…` is
   shown there, and by `SignInFailureNotice` above every other route — the
   header's sign-in link carries whatever page it was clicked from as
   `returnTo`, so a failure can come back anywhere.
5. Start a sign-in from a non-canonical host (the apex, or the toastmusters.com
   dev host). It should hand off to `WEB_ORIGIN` and complete. Started from a
   page that has moved to the main site (the homepage, a guide), it ends on
   `WEB_ORIGIN/account`, signed in: the session cookie only lives on
   `WEB_ORIGIN` until it moves (docs/TOASTMUSTERS_PATHS.md, step 2b).
