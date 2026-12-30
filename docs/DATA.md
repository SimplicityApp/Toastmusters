# What we store, for how long, and how to get it back

The data inventory for #244: every place the product keeps data about people and clubs, how
long each item is kept and what deletes it, and the backup, restore, lookup and consistency
commands run from the owner's Mac (`npm run data`).

KV stays the source of truth. The relational core (accounts, contacts, Stripe customers and
subscriptions, grants, clubs and members) has a schema in `db/migrations/0001_core.sql`; for
now `find` and `reconcile` load KV into it in memory, and D1 comes in slice 2.

## Where the data lives

| Store | What | Kept | Deleted by |
|---|---|---|---|
| Workers KV `PROFILES` | accounts, settings, contacts, billing records, clubs, the meeting archive (table below) | per prefix, below | per prefix, below |
| R2 `CARD_ASSETS` | `card/<uid>/…` a user's card artwork; `club/<club>/…` club logos and shared report images; `club-card/<club>/…` club card sets | until replaced or deleted | an uninstall with "don't keep my data" deletes `card/<uid>/`; replacing a logo deletes the old one |
| Durable Object `CLUB_PLACES` | per club, the uids that hold one of its places | while the club exists | leaving or removal |
| Durable Object `POLL_ROOM` | one live poll: question, tally, who voted | the poll, 24 hours at most | its alarm when the poll expires |
| Stripe | customers, subscriptions, invoices, the buyer's billing details | as Stripe and tax law require | nothing of ours; billing history is kept on purpose |
| Buy Me a Coffee | donations, with the supporter's name, email and note; we keep the payment only (`bmc:`) | as Buy Me a Coffee keeps it | nothing of ours |
| Zoom | the account itself; we hold only its uid, email and name (`contact:zoom:`) | as Zoom keeps it | Zoom; our copy goes with an uninstall that asks for it |
| Resend | announcement and club-link emails sent, with the address | Resend's log retention | Resend |
| PostHog | product events under `zoom:<uid>`, never an email or name | the project's retention | by request, per person |
| Encrypted backups (owner's Mac) | a copy of every KV key below marked "yes" | 30 days; the newest of each environment always | every `npm run data` command deletes older ones |

An uninstall that asks us not to keep the data (`purgeUserData`, `worker/user-data.js`) deletes
the profile, card artwork, contact, settings-move copy, email answer, opt-out and send log. It
keeps the first-seen record, the club membership with its display name and club place, and the
billing records. A club membership ends when the member leaves or is removed, or with the club's
plan when its buyer stops paying; never by an uninstall. The privacy policy (section 4) says so.

## Workers KV: `PROFILES`

One namespace, every key under one of these prefixes (`scripts/lib/kv-keys.mjs`; the test holds
the two lists to each other). "Backed up: no" marks keys that live two days or less.

| Prefix | Purpose | Source of truth | Kept | Deleted by | Backed up |
|---|---|---|---|---|---|
| `profile:zoom:` | synced timer settings | this key | until deleted | uninstall with "don't keep my data" | yes |
| `contact:zoom:` | Zoom account email and name | Zoom `users/me`, copied here | until deleted | uninstall with "don't keep my data" | yes |
| `move:zoom:` | settings copy for the move to the new address | `profile:zoom:` | 120 days after its last write | KV expiry; uninstall | yes |
| `seen:zoom:` | first time the account opened the app | this key | until deleted | nothing | yes |
| `optin:zoom:` | yes to email updates | this key | until deleted | uninstall | yes |
| `optout:zoom:` | unsubscribed from announcement emails | this key | until deleted | opting in again; uninstall | yes |
| `maillog:zoom:` | which announcements were sent | Resend, summarised here | until deleted | uninstall | yes |
| `entitlement:zoom:` | Pro record projected from the Stripe subscription | Stripe | until deleted | nothing (billing record) | yes |
| `grant:zoom:` | Pro given by hand | this key | until its `exp`, or until deleted | by hand | yes |
| `stripe:customer:` | Stripe customer to Zoom user | Stripe metadata | until deleted | nothing (billing record) | yes |
| `stripe:customer-by-uid:zoom:` | Zoom user to Stripe customer | Stripe metadata | until deleted | nothing (billing record) | yes |
| `stripe:event:` | webhook events already handled | this key | 30 days | KV expiry | yes |
| `bmc:` | a Buy Me a Coffee payment: amount, currency, events; nothing about the supporter | Buy Me a Coffee | until deleted | nothing | yes |
| `club:` | club record: name, code, plan, owner, kit | this key | until deleted | nothing | yes |
| `club-by-code:` | join code to club | `club:` | until the code is rotated | code rotation | yes |
| `club-by-customer:` | Stripe customer to club | `club:` | until deleted | nothing | yes |
| `club-by-email:` | billing address to club (magic link) | `club:` | until deleted | nothing | yes |
| `club-pending:` | a paid checkout whose club could not be made | Stripe checkout | until the club is made | club creation | yes |
| `club-creating:` | lock while checkout makes a club | this key | 60 seconds | KV expiry; club creation | no |
| `club-member:` | member row: role, display name, or a block | this key | until the member leaves or is removed | leaving, removal, unblocking | yes |
| `club-of:zoom:` | the club an account is in | `club-member:` | until the member leaves or is removed | leaving, removal; a stale pointer when read | yes |
| `club-presets:` | club's published timing presets | this key | until deleted | nothing | yes |
| `club-cards:` | club's published card set | this key | until deleted | resetting the club cards | yes |
| `club-poll-template:` | club's default poll | this key | until deleted | nothing | yes |
| `club-magic:` | club console magic-link token | this key | 15 minutes | KV expiry; use | no |
| `auth-handoff:` | web sign-in hand-off | this key | 60 seconds | KV expiry; use | no |
| `agenda-ai:` | AI agenda reads per account per day | this key | 2 days | KV expiry | no |
| `meeting:` | club meeting report, list fields in metadata | this key | until deleted | nothing | yes |
| `speech:` | one speech of a club meeting | this key | until merged | merging into its meeting record | yes |
| `poll:` | poll results of a club meeting | this key | until deleted | nothing | yes |
| `report-share:` | shared report link to its meeting | this key | until deleted | nothing | yes |
| `report-share-by-meeting:` | meeting to its shared link | `report-share:` | until deleted | nothing | yes |
| `poll-by-mid:` | open poll of a Zoom meeting | `POLL_ROOM` | the poll, 24 hours at most | KV expiry; closing the poll | no |
| `zoom-poll-by-meeting:` | Zoom poll of a meeting | Zoom | 1 day | KV expiry | no |
| `zoom-polls-of:` | an account's open Zoom polls | Zoom | 1 day | KV expiry; closing them | no |

A new prefix goes in `kv-keys.mjs` and in this table in the same change. Until it does, a backup
copies its keys anyway and names them.

## The commands

`npm run data -- <command> [--env production|dev]`, production by default. Each one reads the
whole namespace once through wrangler (logged in to Cloudflare), and each warns when the newest
production backup is more than 3 days old.

| Command | Does |
|---|---|
| `backup` | writes one encrypted file of every key marked "yes" above, with its expiry and metadata; (every command then deletes backups older than 30 days, never an environment's newest) |
| `restore <file>` | lists the keys in the backup that KV no longer has, with a count per prefix; `--only <prefixes>` narrows it; with `--apply` writes them, never over an existing key |
| `find <text>` | the account, club, membership and billing records for a Zoom user ID, email (any case), club ID or code, Stripe customer or subscription; exits 1 when nothing matches |
| `reconcile` | every disagreement inside KV and between KV and Stripe, by ID only; exits 1 when there is one |
| `key` | makes the backup key and keeps it in the Keychain |

### Backups

- **Key.** `npm run data -- key` once. It makes 32 random bytes and keeps them in the login
  Keychain (service `toastmusters-backup-key`, account `backups`). Copy the key into the password
  manager straight away: without it no backup can be read. `TM_BACKUP_KEY` overrides the Keychain.
- **Where.** `~/Library/Application Support/Toastmusters/backups/`, one file per run,
  `<env>-<time>.tmbackup`, readable by this user only. `TM_BACKUP_DIR` moves it; a folder inside a
  git checkout is refused, because the files hold every stored email address.
- **What.** AES-256-GCM over the gzipped snapshot. A changed file or a wrong key is refused.
- **When.** Daily, production: `npm run data -- backup`. A dev backup only when testing a restore.
- A backup stops, writing nothing and deleting nothing, when a key can't be read; run it again.

### Restore

1. In PostHog, list the users who asked to be forgotten since the backup. Take the uninstall
   event too: `zoom_user_data_purged` is sent only after the purge, and is lost if PostHog is
   unreachable then.
   `SELECT DISTINCT distinct_id FROM events WHERE timestamp > '<backup time>' AND (event = 'zoom_user_data_purged' OR (event = 'zoom_app_uninstalled' AND properties.purge_requested = true))`.
2. `npm run data -- restore <file> --forgotten <ids>` to see what is missing, with a count per
   prefix. The ids are the ones from step 1 (`zoom:<uid>` or bare uids, comma separated, quotes
   are dropped), or `none`. An id with no key in the backup is warned about: check it.
3. Decide which prefixes were lost. Missing is not the same as lost: a key the Worker deleted on
   purpose since the backup is missing too, and writing it back undoes that deletion. A removed
   member gets the club's Pro back (`club-member:`, `club-of:zoom:`), a rotated join code works
   again (`club-by-code:`), an unblocked member is blocked again, a deleted grant gives Pro again
   (`grant:zoom:`), a resolved `club-pending:` and merged `speech:` keys reappear. Unless the
   whole namespace was lost, restore only the lost prefixes with `--only`.
4. `npm run data -- restore <file> --apply --forgotten <ids> [--only <prefix,prefix,…>]`.

For those users, restore skips exactly the keys `purgeUserData` deletes, by running that code, and
puts back their club membership and billing records. Keys that have expired since the backup are
skipped. A backup restores only into the environment it came from.

### Stripe in `reconcile`

`reconcile` reads Stripe with a restricted key that can only read customers, subscriptions and invoices,
from the Keychain (service `toastmusters-stripe-read-key`, account `production` or `dev`) or
`STRIPE_READ_KEY`. Without one it checks KV only and says that Stripe was not checked.
