# Announcement email

One email, sent by hand, to every stored Zoom contact who has email updates on (on by default; a
[stored yes](#asking-for-a-yes)) and has not opted out, or to a [segment](#segments) of them. The command leaves everyone else
out by itself, because Resend allows mail only to people who opted in
([Consent](#consent)). The first
use was the Pro launch email (#260), sent in two parts, on 2026-12-22 and 2026-12-30.

- Control page: `npm run email` (`scripts/announce-ui.mjs`, the page in
  `scripts/announce-ui.html`, its server in `scripts/lib/announce-server.mjs`).
- Send command: `scripts/announce.mjs` (logic in `scripts/lib/announce.mjs` and
  `scripts/lib/announce-actions.mjs`, Resend in `scripts/lib/resend.mjs`, KV through wrangler
  in `scripts/lib/wrangler-kv.mjs`). The page and the command do the same things.
- The switch in the Zoom app and the stored yes: `worker/email-updates.js`, its words in
  `packages/shared/emailUpdates.js` ([Asking for a yes](#asking-for-a-yes)).
- Unsubscribe link and page: `worker/unsubscribe.js`, routed at `/unsubscribe`.
- Bounces and spam reports from Resend: `worker/resend-webhook.js`, at `/api/resend/webhook`.
- The draft campaign: `scripts/announcements/2027-01-pro-launch.json`.

## Quick start

You need `npx wrangler login` to the Cloudflare account (the command reads the contacts
through wrangler) and Node 22.

**Once, before the first send** (details in [One-time setup](#one-time-setup)):

1. Merge and release this to production, so the `/unsubscribe` page is live.
2. Resend: an account, the domain `updates.toastmusters.com` with the DNS records Resend
   gives you, open and click tracking **off**, and an API key that can only send.
3. An unsubscribe signing key: generate it, set it as the Worker secret
   `UNSUBSCRIBE_SIGNING_KEY`, keep a copy in your password manager.

**Every send, with the control page** ([Control page](#control-page)): run `npm run email`,
then work down the page: write the email, enter the keys and mailing address, count
recipients, send yourself a test, then send or schedule for everyone.

**Every send, from the command line** (details in [Writing a campaign](#writing-a-campaign)
and [Sending](#sending)):

1. Write the email: copy `scripts/announcements/2027-01-pro-launch.json`, give it a new `id`,
   edit the text, and remove `"draft": true`.
2. Dry run. Nothing is sent or written; open the sample HTML file it names:

   ```bash
   node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json
   ```

3. Send it to yourself (`--send --only <your address>`, with the three variables in
   [Sending](#sending) set), then press its unsubscribe link to check the link works.
4. Send it to everyone (`--send`, plus `--limit 20` a day on Resend Free: see **Quota** in
   [Sending path](#sending-path-resend-for-this-and-the-club-admin-link)). It asks you to
   type the recipient count first. To have it delivered later instead, add `--at` with a
   time, such as `--at 2027-01-05T09:00-05:00` ([Scheduling](#scheduling)).
5. Watch bounces and complaints in the Resend dashboard ([Bounces and complaints](#bounces-and-complaints)).

## Control page

```bash
npm run email
```

It opens a page in your browser (`npm run email -- --env dev` for dev; `--port` and
`--no-open` if you need them). It works on any computer with the repository, Node 22 and
`npx wrangler login`. On it:

1. **The email.** Pick a campaign file, edit it with a live preview (HTML and plain text, as a
   made-up recipient), and Save. "New copy" starts the next campaign from this one, as a
   draft. Counting and sending always use the saved file, so save first.
2. **Keys and mailing address.** Type the Resend key, the unsubscribe signing key and the
   mailing address, then "Use these". They stay in the running command only: never in a file,
   never shown again, gone when you stop it. Or set `RESEND_API_KEY`,
   `UNSUBSCRIBE_SIGNING_KEY` and `ANNOUNCE_POSTAL_ADDRESS` before starting it. "Check
   unsubscribe link" proves the signing key matches the deployed Worker.
3. **Send.** "Count recipients" is the dry run. "Send test" sends to one contact, by your
   address or Zoom user id. "Send to everyone" sends now or at a set time (your computer's
   time zone; the page shows the UTC time). "Cancel scheduled" calls a scheduled send back.
   Each asks you to type the number of recipients, and the server checks it again.
4. **Contacts.** Every stored contact, A to Z, in a scrollable list you can search by address
   or name and filter by what this campaign does with it: will get it, already sent or
   scheduled, opted out, hasn't said yes, had another campaign lately, not in the segment, same address as
   another, no usable email. Hover a row for its Zoom
   user id, which `--only` and "Send test" also take.

The counts and the list load when the page opens. Reading the contacts takes about 5 to 10
seconds, nearly all of it Cloudflare's API answering wrangler, so the page keeps that read for
two minutes; "Count recipients" always reads again, and so does every send and cancel, so an
opt-out is never missed.

Who can use it: it listens on `127.0.0.1` only, so nothing else on the network reaches it.
The address it prints carries a one-time token that every request needs, and it answers only
requests addressed to itself, so another website open in the same browser can't drive it.
Stop it with Ctrl+C.

## Sending path: Resend, for this and the club admin link

Both kinds of email the product sends go through one Resend account, from
`updates.toastmusters.com`: these announcements, and the club admin link the Worker mails to a
club's billing address (`worker/club-magic.js`, secret `RESEND_API_KEY`). Cloudflare Email
Service carries neither:

- **Recipients.** Email Sending reaches *any* address only on the Workers Paid plan with an
  onboarded sending domain. On Workers Free it sends only to verified destination
  addresses in the account (Cloudflare docs, Email Service → Platform → Limits, "Verified
  destination addresses", and Pricing). Until 2026-12-21 the admin link was sent that way and
  could never reach a treasurer; the owner chose Resend over Workers Paid (US$5 a month).
- **What it may carry.** Cloudflare's own FAQ answers "Can I use Email Service for marketing
  emails?" with "No. Email Service supports transactional email only." An email announcing a
  paid plan is a commercial message, not a transaction the recipient started.

What sharing one account costs, accepted by the owner on 2026-12-21:

- **Quota.** Resend Free is 100 emails a UTC day and 3,000 a month for the whole account.
  Speaker Passport (`passport.toastmusters.com`, its own repo) has sent through it too since
  2026-12-25: up to 70 a day, 60 sign-in codes and 10 report emails. That leaves 30 for the
  campaign and the admin link, so send at most `--limit 20` a day, or move to Resend Pro. With
  the day used up, no admin link goes out until midnight UTC (the Worker logs "Club magic link
  not sent: Resend's daily quota is used up"), and nobody can sign in to Speaker Passport by
  email.
- **Reputation.** A campaign that draws complaints hurts the domain the admin link is sent
  from too. Suppressions are per team: an address that hard-bounced or marked an
  announcement as spam is skipped for the admin link as well. Resend accepts the call and
  shows the email as `suppressed`, so the Worker cannot tell; check the Resend dashboard if a
  treasurer says no link came.

The admin link is tagged `category: club_admin_link` in Resend, to tell the two apart in
the dashboard. It does not use the Worker's `UNSUBSCRIBE_SIGNING_KEY` or a footer: it is a
transactional message the recipient asked for.

Marketing mail may go through Resend's transactional API (Resend docs, "Do you need to add an
unsubscribe link"), but only to people who opted in: see [Consent](#consent). Its Acceptable
Use Policy also asks every bulk send for a company name and address, a reason the recipient is
being contacted, and an opt-out honoured within 7 days. The message footer carries all three.

Why the Transactional batch API rather than Resend Broadcasts: Broadcasts keep the contact
list and the opt-outs in Resend. Here the list and the opt-outs stay in our KV, are deleted on
uninstall with everything else, and Resend only sees each address at the moment it sends.

| Resend | Free | Pro (US$20/month) |
|---|---|---|
| Emails | 3,000 a month, **100 a day** (UTC day) | 50,000 a month, no daily cap |
| Batch call | up to 100 messages, all or nothing | same |
| Rate | 10 requests a second per team | same |

About 170 contacts (production, 2026-12-16) is nine UTC days on Free (`--limit 20`, then the
same command each day), or one run on Pro for a month.

Sending from a subdomain (`updates.toastmusters.com`) keeps the reputation of this mail apart
from the apex `toastmusters.com`, which receives mail for hello@ (Cloudflare Email Routing).
Switching provider later means replacing `scripts/lib/resend.mjs`, which implements one call,
`sendBatch(messages, { idempotencyKey })`, and `sendMagicLink` in `worker/club-magic.js`.

## Where things live

All in the `PROFILES` KV namespace, per Zoom user id:

| Key | Value | Written by | Deleted |
|---|---|---|---|
| `contact:zoom:<uid>` | `{ email, firstName, lastName, updatedAt }` | the three capture doors (`worker/contact.js`) | on uninstall |
| `optin:zoom:<uid>` | `{ optedInAt, wording, default? }` | by default (`default: true`) when the address is first stored (`worker/contact.js`) or the app next sees the person without one (`worker/email-updates.js`), and turning the switch on in the Zoom app ([Asking for a yes](#asking-for-a-yes)) | on uninstall |
| `optout:zoom:<uid>` | `{ optedOutAt, reason?, own? }` | `/unsubscribe`, turning the switch off in the Zoom app, and `/api/resend/webhook` with the reason `complained`, `bounced` or `suppressed` (`own`: the person opted out themselves as well) | on uninstall |
| `maillog:zoom:<uid>` | `{ <campaignId>: { at, to, id } }` | the send command only | on uninstall |

`maillog` is the log of who was sent what: when, to which address, and Resend's message id.
It never holds a message body. It is also what makes a rerun skip everyone already sent to.
Opt-outs and the log are separate keys so that a send, which read the log at its start, can
never write an opt-out away.

A send needs a yes under some uid that shares the address, honours an opt-out under any of
them (an opt-out always wins), sends one message per address, and reads the opt-outs again before every batch. KV takes up to about a minute to
show a new key everywhere, so an opt-out made in the minute before a batch may miss that
batch; CASL allows 10 business days. A contact whose uid no link can be signed for is left
out and counted in the dry run.

Uninstall (Zoom's `app_deauthorized` with `user_data_retention: "false"`) deletes all four
keys (`worker/user-data.js`). A user who later adds the app again is a new contact with no
answer on record, so email is on by default again, even for someone who had opted out. The privacy
policy says so.

Count or inspect them (production; add `--env dev` for dev):

```bash
npx wrangler kv key list --binding PROFILES --remote --prefix 'optout:zoom:'
```

```bash
npx wrangler kv key get --binding PROFILES --remote 'maillog:zoom:<uid>'
```

### Opting someone out by hand

The privacy policy also promises an opt-out by writing to us. Find the uid whose contact
has their address, then look for an opt-out they already have:

```bash
npx wrangler kv key get --binding PROFILES --remote 'optout:zoom:<uid>'
```

If there is one, leave it: it already stops every send, and writing over it would lose its
`reason`. If there is none:

```bash
npx wrangler kv key put --binding PROFILES --remote "optout:zoom:<uid>" "{\"optedOutAt\":$(date +%s000)}"
```

## The link

Every message links to `<ROOT_ORIGIN>/unsubscribe?u=<uid>&s=<signature>`, in the footer
and in the `List-Unsubscribe` header with `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
(RFC 8058), so Gmail and others show their own unsubscribe button.

- The signature is an HMAC-SHA256 of `unsubscribe:v1:<uid>` under the Worker secret
  `UNSUBSCRIBE_SIGNING_KEY`. It does not expire: CASL wants the link to work for at least 60
  days after a send. Rotating the key breaks every link already sent, so don't rotate it
  within 60 days of a send.
- Opening the link (GET) shows a page with one button and records nothing, because mail
  scanners open every link in a message. The button, or a mail client's one-click POST,
  records the opt-out. A wrong or cut-short link gets a 400 page that points to the other
  ways out.
- The route sits ahead of every redirect in `worker/index.js`, so a POST is never redirected.
- If the WAF rule "Block scanner probes" ever answers `/unsubscribe` with a 403 at the edge,
  the rule is the place to look, not the Worker.

## One-time setup

1. **Resend account and domain.** Create the account, add `updates.toastmusters.com` (or
   another subdomain; then change `from` in the campaign), and add the DNS records Resend
   lists to the `toastmusters.com` zone in Cloudflare. Leave open and click tracking **off**
   for the domain: the privacy policy says these emails don't track opens or clicks, and
   click tracking would rewrite the unsubscribe link.
2. **API key.** Create a key with sending access only, limited to that domain. Keep it in
   your password manager.
3. **Unsubscribe key.** One per environment, each different, set as the Worker secret and
   kept in the Mac's login Keychain, where the command and the page read it. Done on
   2026-12-17 for production and dev. To make a new one (it breaks every link already sent,
   so not within 60 days of a send), without the key ever being shown:

   ```bash
   KEY=$(openssl rand -base64 32); printf %s "$KEY" | npx wrangler secret put UNSUBSCRIBE_SIGNING_KEY && security add-generic-password -U -a production -s toastmusters-unsubscribe-signing-key -w "$KEY"; unset KEY
   ```

   For dev, add `--env dev` to `wrangler secret put` and use `-a dev`.

   The Resend key goes in the Keychain the same way. This asks for the key, hidden; paste it:

   ```bash
   security add-generic-password -U -a production -s toastmusters-resend-api-key -w
   ```

   An environment variable of the same name wins over the Keychain. On another computer, set
   the variables or type the keys into the control page instead.
4. **Deploy** the Worker with `/unsubscribe` to production through the usual `dev` → `master`
   release. The send command checks the deployed link before it sends (below).

## Writing a campaign

A campaign is one JSON file. The command checks it and names any field that is wrong.

| Field | Needed | What it is |
|---|---|---|
| `id` | yes | Names this send in the log. A new `id` is a new send; the same `id` resumes and skips whoever already got it. Letters, digits, `-` and `_`. |
| `draft` | no | `true` stops a live send (a dry run still works). Remove it when the copy is final. |
| `draftNotes` | no | Notes to yourself. Never sent. |
| `from` | yes | `"Name <address>"`, on the domain verified in Resend. |
| `replyTo` | no | Where replies go. |
| `subject` | yes | Up to 200 characters. |
| `preheader` | no | The preview line inboxes show after the subject. |
| `greeting` | no | The opening words, such as `Happy holidays`: sent as "Happy holidays, <first name>!". Up to 60 characters, no end mark. Absent means "Hi <first name>,". |
| `paragraphs` | yes | The body, one string per paragraph. An `https://` link in the text becomes clickable. |
| `minDaysSinceLast` | no | Leaves out anyone another campaign wrote to in the last so many days, or is scheduled to. 14 when absent; `0` turns it off, for something people must know now. |
| `segment` | no | The name of a list of people to keep to ([Segments](#segments)). Absent means everyone who said yes. |
| `cta` | no | One button: `{ "label": "…", "url": "https://…" }`. |
| `signoff` | no | Closing lines, one string per line. |
| `sender.name`, `sender.contactEmail` | yes | Who sends it and an address that answers, for the footer (CASL). |

The command adds the rest itself: "Hi <first name>," (or "Hi," without one) unless the campaign
has its own `greeting`, and a footer
with why the person is getting it, the privacy policy link, the unsubscribe link, and
`sender.name`, the postal address and `sender.contactEmail`. The "why" line is fixed: "emails about
new features are on in Toastmusters Timer", and how to turn them off. The email is text and one
optional button: no images, no tracking.

### Segments

A segment is a text file of Zoom user ids, one per line, on the computer that sends:
`~/Library/Application Support/Toastmusters/segments/<name>.txt` (or the folder in
`ANNOUNCE_SEGMENTS_DIR`). The campaign file holds only its name, because this repository is
public. To make one, export a PostHog cohort's distinct ids; the `zoom:` in front may stay.

The list can only narrow a send: the yes, opt-outs, the pause between campaigns and everything else
still apply. When it is missing, empty or holds anything but user ids, nothing is sent. A test
send (`--only`) reaches the one person it names whether or not they said yes, are in the segment
or had another campaign lately. Use it for yourself only. An opt-out always holds.

## Sending

The command reads three values from the environment; on a Mac the two keys also come from
the Keychain (one-time setup, step 3), so only the address is left to set. Don't put them in
a file in the repository. Without the Keychain, type the keys at a hidden prompt to keep them
out of your shell history:

```bash
read -rs RESEND_API_KEY; read -rs UNSUBSCRIBE_SIGNING_KEY; export RESEND_API_KEY UNSUBSCRIBE_SIGNING_KEY
```

```bash
export ANNOUNCE_POSTAL_ADDRESS="<your mailing address>"
```

| Variable | What |
|---|---|
| `RESEND_API_KEY` | the sending key (live send only) |
| `UNSUBSCRIBE_SIGNING_KEY` | the Worker secret of the same name, for that environment |
| `ANNOUNCE_POSTAL_ADDRESS` | the mailing address CASL requires in every message (live send only) |
| `POSTHOG_API_KEY` | optional: the public PostHog project key (`phc_…`), to count each send and cancel in PostHog ([In PostHog](#in-posthog)); `VITE_PUBLIC_POSTHOG_KEY` works too |

1. **Write the campaign.** Copy `scripts/announcements/2027-01-pro-launch.json`. The `id`
   names the send in the log: a new `id` is a new send, the same `id` resumes.
   `sender.name` is the name you trade under, `sender.contactEmail` an address that answers.
   Remove `"draft": true` when the copy is final: a live send refuses a draft.
2. **Dry run.** Nothing is sent or written:

   ```bash
   node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json
   ```

   It prints the number of contacts, how many have no address, have opted out, were already
   sent this campaign, haven't said yes or share an address, the recipients and the batches, then one message
   rendered for a made-up recipient (headers and text, and the path of its HTML part). With
   `UNSUBSCRIBE_SIGNING_KEY` set it also opens a sample unsubscribe link on the deployed
   Worker, which proves the key matches the secret. It ends with anything a live send would
   refuse.
3. **Send it to yourself first,** by your uid or address. It goes through the whole path,
   unsubscribe link and log included:

   ```bash
   node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json --send --only <your uid or address>
   ```

   That logs you as sent, so the full send skips you.
4. **Send.** It asks you to type the recipient count before the first batch:

   ```bash
   node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json --send --limit 20
   ```

   On Resend Free, run the same command again each day after midnight UTC until everyone has
   it (a run that hits the quota just stops). Drop `--limit` on a paid plan.
5. **Afterwards,** look at the bounce and complaint rates in the Resend dashboard the same day
   and the next ([Bounces and complaints](#bounces-and-complaints)). Answer the replies: anyone
   who asks to stop in words, opt out by hand (above).

### Scheduling

Add `--at <time>` to a send and Resend holds the emails and delivers them then. The time is
an ISO 8601 date and time with its zone, 10 minutes to 30 days ahead:

```bash
node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json --send --at 2027-01-05T09:00-05:00
```

`2027-01-05T09:00-05:00` is 9 am Eastern; `2027-01-05T14:00Z` is the same moment in UTC. A
dry run with `--at` shows the time in UTC and in your Mac's zone, so check it there first.
The command hands everything to Resend when you run it, so your Mac doesn't need to be on at
the time.

- **Opt-outs are checked when you run the command, not at delivery.** Someone who
  unsubscribes after you schedule still gets this one email (CASL allows 10 business days).
  Keep the gap short: a day or two, not weeks.
- **On Resend Free, schedule at most 20 a day** (`--limit 20`). Resend's docs don't say
  whether a scheduled email counts against the daily quota when you schedule it or when it
  goes out; a run that hits the quota stops, and the same command the next day schedules
  the rest for the same time if it is still ahead.
- **The log says "scheduled for"** (`scheduledFor` in `maillog:zoom:<uid>`), and a rerun
  skips everyone scheduled, as it skips everyone sent to.

To call a scheduled send back before it goes out, for example to fix a typo:

```bash
node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json --cancel-scheduled
```

It lists how many are waiting and when, asks you to type the count, cancels each one in
Resend and takes it out of the log, so a later `--send` (with or without `--at`) reaches
them again. Needs `RESEND_API_KEY` only. An email whose time has passed has gone out and
can't be cancelled. You can also cancel single emails in the Resend dashboard, but those
stay in the log as sent.

### Bounces and complaints

Resend reports each one to `/api/resend/webhook`, and the Worker acts on it at once:

| What happened | What the Worker does |
|---|---|
| marked as spam | opts the person out, reason `complained` |
| the address no longer takes mail (a permanent bounce) | opts them out, reason `bounced`, if it is still their address |
| Resend refused to send, after an earlier bounce or complaint | the same, reason `suppressed` |
| a passing problem (full mailbox, busy server) | only counts it |

It acts on announcement email alone, which carries its `campaign` and the person's Zoom user id
as Resend tags. The club admin link has neither. Each delivery is signed, and one that can't
be recorded is answered with a 500, so Resend sends it again. Campaigns sent before the webhook
existed have no `uid` tag: opt those people out by hand.

Resend's limits are **0.08% complaints and 4% bounces**, and it can close an account above them.
On about 180 people a single complaint is already over the first, so stop and look at one.

**Setting it up** (once per environment): in Resend, Webhooks → Add webhook, the address
`https://www.toastmusters.com/api/resend/webhook`, the events `email.bounced`,
`email.complained` and `email.suppressed`. Then give the Worker the signing secret it shows:

```bash
npx wrangler secret put RESEND_WEBHOOK_SECRET
```

Without the secret the route answers 503 and nothing else changes. The webhook's page in Resend
lists each delivery with our answer: 200 means the secret matches, 400 that it does not.

### When a run stops

| Message | Meaning | Do |
|---|---|---|
| `daily_quota_exceeded` / `monthly_quota_exceeded` | out of sends on the plan | rerun after the reset; the log skips everyone sent to |
| `log_write_failed` | a batch went out but its log write failed 3 times | rerun **right away**, and don't touch the campaign or its segment: within 24 hours the batch's idempotency key stops Resend sending it twice, and the log is written |
| gave up after 5 tries | Resend kept failing (5xx, network) | rerun within 24 hours for the same protection |
| `validation_error` (403) | the `from` domain is not verified in Resend | finish step 1 of the setup |
| `invalid_idempotent_request` | the same batch was sent with different content within 24 hours | don't edit a campaign mid-send; wait 24 hours or change its `id` |
| `schedule_time_reached` | a scheduled run took so long that the time came within a minute | rerun with a later `--at`; the log skips everyone already scheduled |

Each batch's idempotency key is the campaign id and exactly who is in it. Recipients are
sorted by uid, so a rerun cuts the same batches as long as the same people are in it: an opt-out,
a changed segment, or someone's 14 days ending in between makes different ones.

## In PostHog

Six events, each under the person's PostHog id `zoom:<uid>` (the one the app identifies
them by), with no address, name or message:

| Event | Sent by | Properties |
|---|---|---|
| `announcement_email_sent` | the command or the page, per message Resend accepted | `campaign`, `scheduled`, `scheduled_for`, `test` (a `--only` / "Send test" send), `provider`, `environment`, `$host` |
| `announcement_email_cancelled` | the command or the page, per scheduled message called back | `campaign`, `environment`, `$host` |
| `email_unsubscribed` | the Worker, when `/unsubscribe` records a new opt-out | `campaign` (from the link's `c`), `method` (`one-click` from the mail app's button, `page` from ours), `$host` |
| `email_bounced`, `email_complained`, `email_suppressed` | the Worker, when Resend reports one | `campaign`, `lasting` (`false` for a passing bounce), `$host` |

Sends and cancels are recorded only when the command has the public project key
(`POSTHOG_API_KEY`, or the field on the control page); without it the send works as before and
says it wasn't counted. The Worker uses its own `POSTHOG_API_KEY` secret. `$host` is the
deployment's site, so the project's test-account filter leaves dev out as it does for the
rest of dev. The privacy policy says the analytics count these emails without the address.

The link's `c=<campaign>` is not signed and doesn't need to be: it only labels the event.

The [Announcement emails](https://us.posthog.com/project/295629/dashboard/2521356) dashboard
shows them: sent, called back and unsubscribed per campaign, the unsubscribe rate per
campaign (unsubscribed ÷ (sent − called back)), sends per day and unsubscribes per day by
method. It leaves out test sends (`test`) and, through the project's test-account filter, dev
and the owner's accounts. A scheduled send counts on the day it was scheduled, not delivered.

## What every message carries (CASL, and Resend's AUP)

- Who sends it: `sender.name`, the mailing address, and a contact address, in the footer.
- Why the recipient is getting it: they have emails about new features on in the app (on unless they turn it off), with a
  link to the privacy policy.
- An unsubscribe link in the footer and the one-click headers; it works for at least 60 days
  and is honoured at once (CASL allows 10 business days, Resend 7).
- Plain text and HTML parts, no images and no tracking.

## Privacy policy

`apps/zoom-app/public/privacy.html` covers these emails (Last Updated December 29, 2026):

- What they are for (new features, offers, important changes, requests for feedback), that they
  are on unless the person turns them off, that this is kept with its date and wording, and
  that each one has a way out, as well as the app and writing to us (section 2).
- That an opt-out is kept as a note against the Zoom user id, and that a record of which
  emails were sent, when and to which address, is kept without the emails themselves
  (section 2).
- That a spam report or a dead address stops the emails too, and that the analytics count both,
  without the address (section 2).
- That they are sent through Resend, which receives the address and first name, and that
  they don't track opens or clicks (sections 2 and 6).
- That removing the app deletes the answer, the opt-out note and the record too (section 4), and that
  anyone can ask us to delete the record (section 9).

The policy promises no open or click tracking, so keep Resend's tracking off. If you change
provider, change section 6.

## Consent

Two rules apply, and the second is the stricter one.

**The law (CASL)** needs consent for a commercial message, and accepts implied consent in some
cases. The owner decided on 2026-12-20 to send the Pro launch email to all stored contacts on
implied consent (#260).

**Resend's [Acceptable Use Policy](https://resend.com/legal/acceptable-use)**, as updated on
2026-12-09, accepts only people who "explicitly opted in", and says it does so even where the
law asks for less. It can suspend an account without notice, and the club admin links go through
the same account. On 2026-12-22 the owner put the rest of the launch email on hold for this. It
went out on 2026-12-30, once every contact who had not opted out had a yes on record (below).

So a campaign goes only to people with a yes on record (`optin:zoom:<uid>`). Since 2026-12-29 a
contact gets that record by default when we store their address, as the owner chose (below). There is no option
or campaign field that sends to the others; a send through a provider whose terms accept implied
consent would need its own code. A test send (`--only`) is the one exception, for your own
address.

This file is not for writing to clubs that don't use the app. Never do that through Resend.

### Asking for a yes

The footer's Feedback menu in the Zoom app has a switch, **Email me about new features**. It
starts **on** (owner, 2026-12-29, replacing the 2026-12-22 choice of a switch that starts off),
and nothing pops up to ask. "Learn more" under it says in full what the emails are for, who
sends them and how to stop, with the same choice.

**On by default.** A yes is stored for the person, with `default: true` and wording
`2026-12-default`, when their address is first stored (`worker/contact.js`) or when the app next
sees them without one (`readEmailUpdates`), and for the contacts stored before that by the one-off
`node scripts/backfill-default-optin.mjs --env production [--write]` (a dry run without `--write`).
Never over an opt-out, and never over a spam report. `default: true` tells it from a yes the person
pressed, which has no `default`. Release the privacy policy change first. Resend's policy asks for an
explicit opt-in; this is the owner's decision, made knowing that.

- **Who sees it.** Someone signed in to Zoom whose email we already have
  (`contact:zoom:<uid>`). The Worker decides (`emailUpdates` on `/api/zoom/session`), so an
  answer on one computer counts on all of them.
- **What is kept.** On: the date and the id of the words, by default or pressed. Turning it off: the same
  opt-out note as an unsubscribe, so no later send reaches them. Turning it on again after that,
  or after an unsubscribe, counts. After a spam report or a dead address the app offers nothing,
  even if the person also unsubscribed.
- **Counting.** PostHog gets `email_updates_answered` with `answer` (`yes` or `no`) and `source`
  (`switch` or `learn_more`). Count the list itself with the dry run, or:

  ```bash
  npx wrangler kv key list --binding PROFILES --remote --prefix 'optin:zoom:'
  ```

**Switching it on** (once per environment). A request for consent has to name who is asking and
their mailing address under CASL; Learn more does. That address is not in this public
repository, so **nobody who has turned it off is shown the switch until the Worker has it**. Use the address the
emails carry (`ANNOUNCE_POSTAL_ADDRESS` in [Sending](#sending)). Everyone who opens Learn more
can read it:

```bash
npx wrangler secret put ANNOUNCE_POSTAL_ADDRESS
```

Deleting that secret hides Learn more's address for people who have it off; people who have it on
can still turn it off. The answers stay.

**Changing the words.** They are in `packages/shared/emailUpdates.js`, each version under its own
id: the switch, its hint and Learn more together. Never edit one that has been out: add a new
one, so a stored yes still shows what it was a yes to.

The website has no switch yet.
