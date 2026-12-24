# Zoom scope updates: the reauthorization runbook (#246)

What to do when the Zoom app ships an update that adds or changes OAuth
scopes, so existing users approve it again instead of falling off. Read with
[ZOOM_AUTH_AND_REDIRECTS.md](ZOOM_AUTH_AND_REDIRECTS.md) (the auth states and
where each redirect lands) and, for the December 2026 update,
[ZOOM_SUBMISSION_2026-12.md](ZOOM_SUBMISSION_2026-12.md).

## What Zoom does

- Existing users keep their current authorization for **90 days** after the
  update. Then refresh tokens for the old scopes expire and Zoom requires
  reauthorization with the new scopes
  ([Zoom: updating published apps](https://developers.zoom.us/docs/distribute/published-apps/updating/)).
- In-client `authorize()` completes without a prompt when the user has already
  approved the current scopes, and shows Zoom's consent screen when scopes are
  new or changed
  ([Zoom Apps authentication](https://developers.zoom.us/docs/zoom-apps/authentication/)).
- During the 90 days a user missing the new scope still reports `authorized`.
  The app cannot see from the SDK who has approved the update; only the server
  can, from what that user's approval let it read.
- What a user sees after the grant lapses has not been observed yet. The code
  assumes the app opens in the `authenticated` state inside Zoom, or that Zoom
  opens the Marketplace **Direct landing URL** (the website root) in the
  browser.

## What each surface does

| Where the user is | What they see | Code |
|---|---|---|
| Zoom panel, `authenticated` | Amber banner and a once-per-session modal: **Approve in Zoom** (`promptAuthorize`), with the install URL in the browser as the fallback, a browser-timer escape hatch and a "Why?" link | `ZoomConnectionNotice.jsx` |
| Zoom panel, `authorized` but missing a new scope | Nothing, unless the update adds `user:read:user` and contact capture is on: then `authorize()` at an idle moment, and a weekly **Approve in Zoom** card after a skip | `contactCapture.js`, flag `contact_capture` |
| The Zoom host opened in a browser | The "not connected" notice; a browser that never ran the app reads it as **Add to Zoom** | `ZoomConnectionNotice.jsx` |
| Website root, browser carrying `tt_approved` | 302 to `/reconnect?source=marked_root` | `worker/reconnect.js` |
| Website root, any browser, while a campaign runs | A red note beside the homepage's **Add to Zoom**, with a line to a ring around that button: "Zoom sent you here? We updated the app. Add it to Zoom again" | `ReconnectBanner.jsx` |
| After approving in the browser | `/oauth/redirect?welcome=back`: "You're reconnected" with **Open in Zoom** | `OAuthRedirect.jsx` |

`tt_approved` is host-only. A mark set on `www.timer.simple-tech.app` cannot be
read on `www.toastmusters.com`, so on the day the website moves (step 2b of
[TOASTMUSTERS_PATHS.md](TOASTMUSTERS_PATHS.md)) every existing mark stops
working. The banner does not depend on it.

## Before submitting

- [ ] Batch scope changes; one reauthorization wave per batch.
- [ ] Mark a scope Optional where the feature can do without it.
- [ ] Decide whether contact capture is on in production for this update. If
      it is, write down who sees Zoom's consent screen and who sees nothing.
- [ ] Release notes for users (the "Release Notes for User" field). For the
      December 2026 update:

      > Toastmusters Timer now asks Zoom for your email address and name, so we
      > can email you about important changes, new features and the occasional
      > request for feedback. Every email has an opt-out, and the details are
      > deleted if you remove the app and choose not to let us keep your data.
      > Because the app asks for something new, Zoom will ask you to approve it
      > once, now or within the next three months. If Zoom opens our website
      > instead of the timer, click **Approve in Zoom** there and go back to
      > your meeting. Your agendas, roles and reports stay where they are.

- [ ] Support reply, ready to paste:

      > Zoom asks you to approve an app again when the app's permissions
      > change. Open https://www.toastmusters.com/reconnect, click **Approve in
      > Zoom**, then reopen Toastmusters Timer in your meeting. Your agendas,
      > roles and reports are kept.

## On the day Zoom approves the update

1. Set `approvedOn` in [`packages/shared/reconnectCampaign.js`](../packages/shared/reconnectCampaign.js)
   to the approval day (`'YYYY-MM-DD'`, UTC). For a later update, give
   `id` a new value too. Merge to `dev`, then to `master`. From that day the
   homepage shows the banner; it comes down by itself 120 days later (the
   90-day deadline plus a month).
2. Fill in the campaign log below: approval day, deadline, banner end.
3. Contact capture goes on only with its own go-ahead; this runbook is not one.

## While the campaign runs

Exclude dev hosts and the owner's test identity from every count. What the
events can tell:

- Homepage note: `cta_clicked` with `location = 'reconnect_banner'`,
  `cta = 'approve_in_zoom'` and `campaign`. Until 2026-12-23 it was a banner that also
  linked to `/reconnect` (`cta = 'reconnect'`, then `source = 'homepage_banner'` there).
  A returning user who clicks the ringed **Add to Zoom** instead counts as `add_to_zoom`. Every visit to `/` in the
  window shows it, so `/` pageviews count the views.
- Reconnect page: `cta_clicked` with `page = '/reconnect'`, by `source`
  (`marked_root`, `homepage_link`, `homepage_banner`, `direct`, `other`) and
  `cta`. Only `marked_root` says the browser carried the mark; the cookie is
  HttpOnly.
- Approvals in the browser: `zoom_app_installed` with `welcome = 'back'`
  (returning browser) or `'new'`.
- In the panel: `zoom_connection_degraded` with `returning_user = true` is
  the lapse signal. Most of that event is first-time guests: on 2026-12-15,
  over 90 days, 3 people in the `unauthorized` state had
  `returning_user: true`, against more than 50 with `false`. Contact capture adds `contact_capture_prompted`,
  `_skipped`, `_saved` and `_dismissed`, each with `source: auto | card`.

```sql
SELECT properties.source AS source, properties.cta AS cta, count(DISTINCT person_id) AS people
FROM events
WHERE event = 'cta_clicked'
  AND properties.page = '/reconnect'
  AND properties.$host NOT LIKE '%dev%'
  AND timestamp > now() - INTERVAL 30 DAY
GROUP BY source, cta
ORDER BY people DESC
```

In the week before the deadline and the month after it, watch for a rise in
`zoom_connection_degraded` with `returning_user = true` and in `welcome = 'back'`.

## Campaign log

| Campaign id | Adds | Approved | Deadline | Banner until | Notes |
|---|---|---|---|---|---|
| `scopes-2026-12` | `user:read:user` | 2026-12-20 (Zoom approved 12-15; activated on launch day) | 2027-03-20 | 2027-04-19 | Website moves to `www.toastmusters.com` the same day, so every existing `tt_approved` mark stops working |

## Not built yet

Planned in #246: a reauthorization card led by the timer rather than by
"stay in touch", a cadence that tightens near the deadline, prompt outcomes
kept on the server, a per-user scope epoch for the next update, an admin
approval path, and a cohort dashboard.
