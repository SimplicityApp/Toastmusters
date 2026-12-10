---
id: zoom-app-load
title: The Zoom app loads from the zoom host, and its bundles come from the webview's cache
status: draft
covers:
  - apps/zoom-app/index.html
  - wrangler.jsonc
automated:
  - worker/routing.test.js
needs:
  - dev deployed
  - the test device signed in and the dev app approved (the usual state)
  - Workers Observability for `toastmaster-timer-dev` in the user's Chrome (ZL-04's evidence;
    `tail.sh` drops a cold open's requests)
verified_at: never
verified_on: never
---

# The Zoom app loads from the zoom host, and its bundles come from the webview's cache

How the Zoom client gets the app: the `zoom.<domain>` host answers every path with the Zoom
SPA shell, stamped with the launch marker (`worker/index.js`, `routeAssets` and
`fetchZoomShell`), and the shell pulls about 50 content-hashed chunks from `/zoom/assets/`.
Since `fix/asset-cache-hits` the Worker fetches the shell by its clean URL (`/zoom/`, not
`/zoom/index.html`, which the asset store answers with a redirect) and sends the hashed chunks
as `public, max-age=31536000, immutable`; the shell's icon is an empty `data:` URL, so the
client no longer asks for `/vite.svg` (which the zoom host answered with the whole shell).

`worker/index.js` is not in `covers`, for the reason `timer-sounds` gives: every Worker change
would drift this spec. A change to the zoom host's routing or headers there is still this
spec's business: review it against these steps.

## Purpose
Catches an app that no longer opens in Zoom after a change to how the shell or its bundles
are served (a redirect the embedded browser does not follow, a shell without its launch
marker, a cached 404 for a chunk), and a webview that ignores the bundles' cache headers and
fetches every chunk again on each open.

## Steps

### ZL-01 · auto · The shell, in one asset request, with its launch marker
Do: `curl -s -D - https://zoom.timer-dev.simple-tech.app/ -o shell.html`, then read `shell.html`.
Expect: `200`, `cache-control: no-store`, no `location`; the body has
`<meta name="zoom-launch" content="browser">` and `<link rel="icon" href="data:," />`, and no
`href` to `/vite.svg` (the comment above the icon names it; that is fine).
Evidence: the headers and the grep, in the run log.

### ZL-02 · auto · Hashed chunks are immutable, a missing one is not
Do: take one `/zoom/assets/index-*.js` path from `shell.html`; `curl -s -o /dev/null -D -` it on
the zoom host, the same file as `/assets/index-*.js` on the zoom host, and a made-up
`/zoom/assets/index-gone.js`.
Expect: the two real paths: `200` and `cache-control: public, max-age=31536000, immutable`. The
made-up one: `404`, and no `immutable`.
Evidence: curl headers.

### ZL-03 · auto · The app opens in the meeting and drives the video
Do: in the test meeting, open Toastmasters Timer from Apps (a cold open: close it first if it is
open). Start any role's timer and let it reach its first card, then Reset.
Expect: the panel renders within 5 s with no connection notice; the virtual background shows the
timer card; Reset clears it.
Evidence: snap of the panel and the video; the Worker's Observability for the zoom host in that
minute: `GET /` 200 and the `/zoom/assets/*` chunks 200, no `/vite.svg`, no `/favicon.ico`.

### ZL-04 · auto · A second open takes the chunks from the webview's cache
Do: note the time, then ⋯ → Refresh app (or Close current app and open it again). Wait for the
panel.
Expect: the panel renders again. Observability for the zoom host in that minute shows `GET /`
(the shell is `no-store`) and few or no `/zoom/assets/*` requests, against about 50 in ZL-03.
Before this change each chunk came back as a `304` revalidation on every open.
Evidence: Observability: `$workers.event.request.url` grouped, zoom host, each minute's window.

## Not covered
- Zoom on Windows (CEF/WebView2) caching: run ZL-03/ZL-04 on machine B when one is in the run.
- The asset cache hit rate itself: Cloudflare's dashboard metric, read by hand after a deploy
  to production (Workers → toastmaster-timer → Metrics).
