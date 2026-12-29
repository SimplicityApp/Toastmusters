# Architecture: add D1 sidecar for relational Pro core (keep KV/R2/DO/PostHog) (#244)

## Problem
Users, clubs, memberships and subscriptions live in KV as separate keys joined by hand-built
indexes. Nothing checks that they agree with each other or with Stripe, nothing backs them up,
and a support question means reading keys one by one. The issue asks for a phased move of that
core to Cloudflare D1.

**Recommendation: approve D1, but build the safety net first.** This PR adds backups, a restore,
a support lookup and a consistency report, all run from the Mac. It writes the D1 schema and
proves it on real data in a temporary in-memory SQLite database. The D1 databases come in the
next slice, when the Worker has something to write to them.

## Findings
**Size.** Production has fewer than 1,000 KV keys, and only a handful are club, member or
billing rows (2026-12-29). A copy of everything can be read and rebuilt in one go, so the
issue's outbox, repair job and long dual-write period solve a problem this data doesn't have.

**What is missing today**
- No backup, export, scheduled job or reconciliation exists for KV, R2 or Durable Objects.
- Everything is in one namespace, `PROFILES`, under 34 key prefixes. `ENTITLEMENTS` is
  supported (`worker/entitlements.js:30`) but bound nowhere.
- The production image bucket is empty, so there are no images to back up yet.

**What an uninstall leaves behind.** When Zoom says not to keep a user's data, `purgeUserData`
(`worker/user-data.js:27`) deletes the profile, card images, contact, settings-move copy, email
choices and send log. It leaves `seen:`, `club-of:`, the `club-member:` row with its display
name, and the club place. That is what we want (Q4), but the privacy policy doesn't say so.
Billing records stay on purpose.

**Where the issue's schema doesn't fit the data**

| Issue | Today's data | Schema below |
|---|---|---|
| unique Stripe customer on `subscriptions` | nothing stops one customer having two subscriptions: checkout doesn't check for one (`worker/billing.js:216`) | own `stripe_customers` table; only the subscription ID is unique |
| members have a role | blocked rows have no role (`{displayName, blockedAt, blockedBy}`) | `role` may be null |
| member state `removed` | leaving or being removed deletes the row | no such state; the audit log records it from slice 2 |
| club has an owner | older clubs may have none (`worker/club-admin.js:199`) | owner may be null |
| internal user ID | every key already uses the Zoom user ID | the Zoom user ID is the key |
| contact fields on `users` | an uninstall deletes the contact but not the account | own `contacts` table, so deletion is one row |
| join code as hash + last four | short code, shown in the club console | keep it readable (Q5) |
| `entitlement_projection` | worked out on each read from the subscription, grant and grace period (`worker/entitlements.js:97`) | not stored: one more copy to drift |

**Platform**
- `wrangler kv key list` returns each key's expiry and metadata, but `kv bulk get` returns only
  values. A backup needs both calls: `meeting:` and `speech:` lists depend on the metadata.
- D1's free plan covers this many times over (500 MB per database, 5M rows read and 100k
  written a day). Its built-in history goes back 7 days, so it doesn't replace a backup.
- Cron jobs on the free plan get 10 ms of CPU, too little to encrypt a full export.
- `speaker-passport` already runs D1 on this account, with plain SQL migrations applied by hand.

**Reuse:** `scripts/lib/wrangler-kv.mjs` (bulk KV), `scripts/lib/keychain.mjs`, and
`scripts/lib/outreach/db.mjs` (`node:sqlite`, migrations, refuses paths inside a checkout).

## Approach
### This PR: slice 1, no Worker change
One command, `npm run data -- <command> [--env dev]`:

| Command | What it does |
|---|---|
| `backup` | reads every key with its value, expiry and metadata; writes one encrypted file; deletes backups older than 30 days |
| `restore <file>` | lists what is missing from KV; `--apply` writes only those keys and never overwrites one |
| `find <text>` | shows the account, club, membership and billing rows for a Zoom user ID, email, club ID or code, Stripe customer or subscription |
| `reconcile` | lists every disagreement inside KV, and between KV and Stripe |

- `scripts/lib/kv-keys.mjs`: the list of key prefixes, each with purpose, source of truth, how
  long it is kept, what deletes it, and whether to back it up. Keys that live two days or less
  (sign-in hand-offs, magic links, open polls, AI counters) are left out of backups. A key with
  an unknown prefix is backed up and reported.
- `scripts/lib/kv-snapshot.mjs` reads KV once for all four commands. `wrangler-kv.mjs` gains a
  list with expiry and metadata, and `putMany` learns to write them.
- `scripts/lib/backup.mjs`: AES-256-GCM through `node:crypto`, key in the Keychain, files in
  `~/Library/Application Support/Toastmusters/backups/`, readable by this user only.
- `restore` never brings back what an uninstall deleted. It needs the list of IDs from PostHog's
  `zoom_user_data_purged` events since the backup, and for those users skips the keys
  `purgeUserData` deletes. Their club membership and billing records are restored (Q4).
- `db/migrations/0001_core.sql` is the schema below. `find` and `reconcile` load the snapshot
  into it in memory, so no readable copy of the data is written to disk. Slice 2 applies the
  same file to D1.
- `docs/DATA.md`: the data inventory and the retention and deletion table for KV, R2, Durable
  Objects, Stripe, Zoom, Resend and PostHog, plus the backup and restore steps.
- Privacy policy, section 4: one sentence saying encrypted backups are kept up to 30 days, and
  one saying a club membership outlasts an uninstall, until the member leaves or is removed.

```sql
users            (zoom_uid PK, first_seen)
contacts         (zoom_uid PK → users, email, first_name, last_name, updated_at)   index lower(email)
stripe_customers (stripe_customer_id PK, zoom_uid → users)
subscriptions    (stripe_subscription_id PK, stripe_customer_id → stripe_customers, zoom_uid → users,
                  status, price_lookup_key, current_period_end, cancel_at_period_end, updated_at)
grants           (zoom_uid PK → users, reason, expires_at)
clubs            (id PK, name, code UNIQUE, owner_uid, stripe_customer_id, billing_email, plan, status,
                  current_period_end, cancel_at_period_end, timezone, version, kit_json, created_at)
club_members     (club_id → clubs, zoom_uid → users, role, display_name, added_at, blocked_at, blocked_by_json,
                  PK (club_id, zoom_uid), UNIQUE (zoom_uid) WHERE blocked_at IS NULL)
```

`reconcile` checks:
- **Inside KV:** customer ↔ user links; club ↔ code, customer and billing email; live member row
  ↔ `club-of:`; an account in two clubs; an owner without a member row; a club whose plan
  differs from its buyer's; payments still waiting for a club.
- **Against Stripe:** a live subscription with no Pro record; a Pro record that isn't the
  customer's live subscription; a different status or end date; a customer with two live
  subscriptions.

### Later slices, each its own issue
| Slice | What | When |
|---|---|---|
| 2 | Create the D1 databases (dev, production). One writer each for members and clubs. Every change is also copied to D1, best effort, behind a `D1_SHADOW` setting. `audit_log` starts here. An uninstall also deletes the D1 contact. KV stays the source of truth, and the copy can be rebuilt from it at any time | right after slice 1: the history of who joined, left or was blocked can't be recovered later |
| 3 | Stripe event IDs and subscriptions read from D1 | at the trigger in Q1 |
| 4 | Membership reads from D1, then the manual KV indexes go | after slice 3 has run cleanly |

The meeting archive, polls, profiles, images and live polls stay where they are. Analytics
clean-up, including speaker names in events, is already #245.

### Rejected
- **Create D1 now and import into it:** nothing would read it, and it would be a second place
  holding personal data that every deletion has to reach.
- **The issue's outbox and repair job:** a full rebuild does the same with less to go wrong.
- **Backups from a Worker cron into R2:** too little CPU, and lost together with the account.
- **Postgres or Supabase:** no need at this size, as the issue says.

## Acceptance criteria
- AC-1: Given a key prefix in `kv-keys.mjs`, `docs/DATA.md` has a row for it, and the reverse.
- AC-2: Given KV with values, expiries and metadata, when `backup` runs, then one encrypted
  file holds all three for every key except the short-lived prefixes, only this user can read
  it, and no key name or value appears in it as plain text.
- AC-3: `backup` stops with a clear message, leaving no file and deleting no old backup, when
  the Keychain has no key, the folder is inside a git checkout, or a listed key's value can't
  be read and the key hasn't expired.
- AC-4: After a successful backup, files older than 30 days are deleted. The newest never is.
- AC-5: Every `data` command warns when the newest production backup is more than 3 days old.
- AC-6: `restore` refuses a changed file or a wrong key. Without `--apply` it writes nothing.
  With it, only missing keys are written, with expiry and metadata, skipping expired keys. For
  a user on the forgotten list it skips exactly the keys `purgeUserData` deletes, and restores
  their club membership. It won't apply without that list.
- AC-7: Loading a snapshot twice gives the same rows. A record that breaks a schema rule is
  reported with its key and the rule, and the rest still load.
- AC-8: `find` returns the same account whether given its Zoom user ID, email (any case), club
  ID or code, Stripe customer or subscription. No match says so and exits 1.
- AC-9: `reconcile` reports each disagreement listed above once, with both sides, using IDs
  only (no names or emails). It exits 1 when it finds any. Without a Stripe key it says Stripe
  was not checked.
- AC-10: The privacy policy names the same number of days as the backup code, and says a club
  membership stays after an uninstall.
- AC-11: A dev backup, restored into an empty local KV store, reads back the same values,
  expiries and metadata.

## Test list
| AC | Unit | Playwright | Zoom-client |
|---|---|---|---|
| AC-1 | `scripts/lib/kv-keys.test.js` NEW | — | — |
| AC-2 | `scripts/lib/kv-snapshot.test.js` NEW, `backup.test.js` NEW, `wrangler-kv.test.js` | — | — |
| AC-3 to AC-6 | `scripts/lib/backup.test.js` | — | — |
| AC-7, AC-8 | `scripts/lib/core-db.test.js` NEW | — | — |
| AC-9 | `scripts/lib/reconcile.test.js` NEW (made-up KV and Stripe data) | — | — |
| AC-10 | `scripts/lib/backup.test.js` reads `privacy.html` | — | — |
| AC-11 | — (needs Cloudflare access) | — | — |

AC-11 is run by hand on dev and its output summarised in the PR, with counts only. So are the
first `backup`, `find` and `reconcile` on production, which only read. No Zoom run is needed:
nothing the Zoom client loads changes except the privacy page's text.

## Risk
Low. No Worker code, `wrangler.jsonc` or other `riskHigh` path changes. The commands read
production and write it only through `restore --apply`. The real risks are the backup files,
which hold every stored email address, and losing the key, which makes them useless. Hence
encryption, the 30-day limit and a second copy of the key (Q2). Slices 2 to 4 will be high risk.

## Decisions (owner, 2026-12-29)
- **Q1. Order: yes.** Safety net now, D1 in slice 2 right after, moving reads only when there is
  a reason: five paying clubs, or the first support case caused by KV records that disagree.
- **Q2. Backups: yes.** On the owner's Mac, daily, kept 30 days, and only the owner can restore.
  The backup tool makes the key and keeps it in the Keychain; the owner keeps a second copy in
  their password manager.
- **Q3. `reconcile` may read live Stripe: yes**, with a new restricted key that can only read
  customers and subscriptions, kept in the Keychain. Until it exists, `reconcile` checks KV only.
- **Q4. An uninstall does not end a club membership.** It ends when the person paying doesn't
  renew, or when a member leaves or is removed. The Worker already works this way, so nothing
  changes there: when the subscription ends, the club loses Pro at the end of the paid period and
  its records stay, so renewing brings it back. The owner and the last admin can't leave or be
  removed (`worker/club.js:412`, `worker/club-admin-routes.js:303`). The first-seen record stays too.

## Open questions
None for this PR. Needed only for slice 2:
- **Q5. Keep club join codes readable in D1?** Default: yes. The console shows them anyway, and
  hiding all but four characters of so short a code protects little.
- **Q6. Where should D1 live?** Default: Eastern North America, like the image buckets and
  Speaker Passport. A database can't be moved later, only copied to a new one.
- **Q7. How long do we keep the audit log and Stripe event IDs?** Default: two years, and 90
  days. The audit log holds IDs, never names or emails.

## Follow-up (not in this PR)
- **#336:** a late event for an old subscription can take Pro away from someone who is paying.
  Found while planning this. It gets its own fix and doesn't wait for slice 3.
