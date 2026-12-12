# Toastmusters project facts for test runs

Verify anything here against the repo before relying on it — ids and hosts change.

## Environments
| | Dev | Prod |
|---|---|---|
| Worker | `toastmaster-timer-dev` (`wrangler … --env dev`) | `toastmaster-timer` |
| Web origin (`WEB_ORIGIN`) | `https://www.timer-dev.simple-tech.app` | `https://www.toastmusters.com` |
| Zoom sidebar host | `zoom.timer-dev.<domain>` | `zoom.timer.<domain>` |
| Zoom Home URL (Marketplace) | `https://zoom.timer-dev.toastmusters.com` | `https://zoom.timer.toastmusters.com` |
| Zoom app client id | `kgpoX2A6TY2BvdctzK9iw` | `DsFHK5sNQs2_VFyeQky2sg` |
| KV `PROFILES` | `4e1f8e3bbef340ee9d7a5d14fbdeeb26` | see `wrangler.jsonc` top level |

Domains: both `simple-tech.app` and `toastmusters.com` hosts are attached; `www.` is the
website, `zoom.` routes every path to the sidebar app (so never open the console on `zoom.`).

Deploy dev: `npm run cf:deploy:dev` (build + `wrangler deploy --env dev`).

## Entitlement gate
`env.dev.vars.ENTITLEMENT_ENFORCE`: `"0"` = server treats everyone as entitled (dev default;
the UI still shows plans). `"1"` = production behaviour; needed to test 402/403 refusals and
club lapse. Flipping it for a spec's `needs` is pre-approved (CLAUDE.md "Standing approvals");
revert + redeploy at the end — while `"1"`, other dev testers without Pro are refused sync.

## Club tooling
- `node scripts/club-cli.mjs pending|create|show|rotate|backfill-club-of --env dev …`
  (`create` also takes `--customer cus_…` to link Stripe; `rotate --club <id>`;
  `backfill-club-of` is dry until `--apply`).
- Since #167 a club belongs to Zoom accounts: a signed-in, approved account joins with the
  code (3 places besides the owner, the count kept by the `ClubPlaces` Durable Object), and
  the club follows that account. There is no club token, no `X-Club` header and no
  `club-device:` row; every club request carries the session (Bearer in Zoom, cookie on the
  web).
- Useful keys: `club:<id>` (`ownerUid`), `club-by-code:<CODE>`, `club-member:<id>:zoom:<uid>`
  (`{role,…}`, or `{blockedAt,…}` when blocked), `club-of:zoom:<uid>` (`{clubId, at}`),
  `club-pending:<cus>`.
- Device state lives in `localStorage`: `toastmaster_club` (the account's copy: uid, ver,
  plan, role, isOwner…), `toastmaster_club_presets`, `toastmaster_club_outbox` (speeches not
  yet uploaded); sessionStorage `toastmaster_pending_club_code` holds a code a guest typed
  before approving the app.
- The admin console's Zoom door is the account's own club (`club-of`), so signing in with
  Zoom in any browser is enough; the billing-address link is the other door.

## Test plans and past runs
- `e2e/zoom-client/` — **versioned specs, the source of truth** (see its README and INDEX).
- `docs/ZOOM_TEST_PLAN.md` — reviewer-facing steps (1, 1b, 1c, 2, 3, 3b, P1–P7).
- `.humanlayer/tasks/define-pro-features-plan-with-code-call-stacks-6t488q/06-zoom-client-test-plan-club-pro.md` — deep Club Pro plan.
- `test-runs/2026-09-28-club-pro/run.md` — the reference run this skill was built from.
