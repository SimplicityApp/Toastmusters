# Epic plan: Speaker Passport v1 (#315)

This plans the epic. It adds no feature code. Each child issue below gets its own plan and PR
once the scope is approved.

## V1 in short

A free, private page at `/passport` on the website. A member signs in with Zoom and sees:

1. the speeches and roles they have done, typed in or picked from a pasted timer report;
2. what is left in their current Pathways level;
3. a "Copy for Base Camp" button that lists their roles with dates.

No other member, club or visitor can see it. The member can download it or delete it at any time.

| | Issue | Depends on | Risk |
|---|---|---|---|
| P1 | A private store for one member's record (no screen, flag off) | | high |
| P2 | The page: log speeches and roles, download, delete | P1 | low |
| P3 | What is left in my level, and Copy for Base Camp | P2 | low |
| P4 | Paste a timer report to save my time | P2 | low |
| P5 | Privacy policy and account text, then open it to everyone | P2, P3, the speaker-name part of #245 | high |
| P6 | One line in copied timer reports that points to the passport | P4, P5 | low |

P3 and P4 can run side by side. P5 does not wait for P4.

## Why this scope

**Why members would come back.** Since October 2025 every level of the six current paths, in
English, needs named meeting roles as well as projects, and a role counts only while the member
works in that level ([Toastmasters' FAQ](https://www.toastmasters.org/Education/Education-Programs-Faq),
"Pathways Enhancements", questions 2, 9 and 12, read 2026-12-24). Members enter the roles and
dates in Base Camp themselves. A log that shows which roles are still missing is useful before
each meeting, and again when a level is submitted.

**What the epic assumes that the code does not do** (`origin/dev` at 5b0e8c8):

| Epic | Code today |
|---|---|
| Timer data "flows in automatically" | A stored speech has a typed name and no person id (`normalizeSpeech`, `worker/club-meetings.js`). Only Pro clubs' speeches reach the server; everyone else's stay on the timer's device (`recordSpeech`, `packages/shared/clubArchive.js`). |
| "Roles taken" come from the timer | The role on a speech is a timing preset, such as "Standard Speech". Agenda import drops Toastmaster, Chairperson, Timer, Table Topics Master and Sergeant at Arms (`packages/shared/agendaReader.js:46`). |
| "Club-visible" data | A club in the app is its owner plus 3 accounts (`CLUB_PLACES`, `worker/club-places.js`). Most real members are not in it. |
| "Officer-verified" | The app knows who administers a paid club. It does not know who holds a Toastmasters office. |
| "End of a timer meeting offers analysing the speech just given" | The person at the timer is not the speaker. |

**What the timer's data can give.** In the last 90 days about 4 in 10 finished speeches had no
name, and few names came back on a second day. A passport filled only by the timer would be
nearly empty, so typing has to work first and the timer adds to it.

**How the timer's data gets to the member.** Some timers copy the report as text to paste into the
club chat. Few do today, but where they do, the message reaches the speaker in any club, free or
Pro. In P4 the member pastes it into the passport and picks their line.

A one-tap link carrying the report's rows was considered and dropped:
- as we set it up today, posthog-js copies the whole address, the part after `#` included, into
  its cookie and its `/flags` request, so other speakers' names would reach our server and PostHog
  (its `disable_capture_url_hashes` setting would stop this);
- the rows would have to survive a Zoom sign-in that always ends on one host (`WEB_ORIGIN`);
- a report holds everything since the timer last pressed Clear, so the link can pass 2,000
  characters, and Zoom's chat may cut it.

Pasting costs the member two more steps and has none of these problems. If P4 is used a lot,
the one-tap link can be planned with these three points solved.

## Who a member is

- A member is their signed-in Zoom account, written `zoom:<uid>`. The Worker takes it only from
  `readSession()` and never from a path, query or body. PostHog and the KV keys already use this
  string, and AI Coach (#316) uses the same one. Two deletions have no session: Zoom's signed
  uninstall webhook (P1 AC-8) and the owner's delete (P5 AC-3).
- A typed name never becomes a person by matching. Names repeat, change spelling, and are
  sometimes a Table Topics question.
- Two Zoom accounts are two people. Zoom guests have no uid and cannot have a passport. Someone
  with no Zoom account cannot have one in v1.
- The Zoom contact name and email (`contact:zoom:<uid>`) were collected for email. The passport
  does not read or show them.

## Data model

One Durable Object per member: class `Passport` (`worker/passport-store.js`), binding
`PASSPORTS`, `idFromName('zoom:<uid>')`, the next free migration tag (`v3` today) in both
environments of `wrangler.jsonc`. It uses only the key-value calls `worker/durable-object-fake.js`
already supports.

**`meta`**: `{ v: 1, subject, createdAt }`. Written with the first record, never on a read.

**`entry:<id>`**: one thing done at one meeting. A speech is an entry whose role is `speaker`.

| Field | Type | Notes |
|---|---|---|
| `id` | UUID | Made on the device, so a retry cannot duplicate |
| `role` | enum | `speaker`, `table_topics_speaker`, `evaluator`, `general_evaluator`, `toastmaster`, `topicsmaster`, `timer`, `ah_counter`, `grammarian`, `introductory_mentor`, `club_mentor`, `successful_club_series`, `better_speaker_series`, `leadership_excellence_series`, `club_role` |
| `roleLabel` | string ≤ 60 or null | Only for `club_role` |
| `date` | `YYYY-MM-DD` | |
| `clubName` | string ≤ 80 or null | |
| `title` | string ≤ 120 or null | |
| `projectId` | string or null | From the catalog: the project of a speech, or the presentation of a series entry. A project's id includes its path, so a speech counts in one path only |
| `seconds` | integer or null | |
| `via` | `typed` or `pasted_report` | How it was entered |
| `source` | `self` in v1 | The trust level. Set by the server |
| `createdAt`, `updatedAt` | ms | |

At most 1,000 entries per member.

**`path:<pathId>`**: `{ level (1–5 or 'complete'), levelStartedOn, completedLevels: [{ level, on }],
doneProjects: [projectId], nextProjectId, current, updatedAt }`. The member enters all of it.
"Done" and "still to do" are worked out when the page is shown and never stored.

**Catalog**: `packages/shared/pathways.js`, plain data. All 13 paths have an id, a name and a
status (6 current, 5 legacy, 2 vintage). Projects, series presentations and role needs are filled
in for the English version of the six current paths only.

**Why a Durable Object and not KV or D1**
- KV can take a minute to show a change, so a saved entry could be missing on reload, and a
  "delete everything" that lists keys could miss one. `ClubPlaces` exists for the same reason.
- #244 proposes D1 for users, clubs and billing, and is not decided. Nothing in v1 reads across
  members, which is what D1 is for. One object per member needs no `users` table and is deleted
  with one `deleteAll()`.
- The cost: no query across members, for support or statistics. If #244 lands and the passport
  should move, each object can be copied the next time its owner opens the page.

**Keeping and deleting**
- Kept until the member deletes it.
- Deleted when Zoom reports an uninstall with `user_data_retention: "false"`, through
  `purgeUserData` (`worker/user-data.js`), like the synced settings.
- Usage events already in PostHog stay there after a passport is deleted. They hold no content.
- Cloudflare can restore a SQLite Durable Object to any point in the last 30 days
  ([docs](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). The
  policy must not promise that a deletion is immediate everywhere.

## Trust levels

The level says where a record came from and whether anyone checked it. The server sets it. A
level sent by the browser is ignored.

| Level | Label | What it proves | Built |
|---|---|---|---|
| Self-reported | "You added this" | The member says so | v1 |
| Timer-recorded | "From the club timer" | A speech with this time is in that club's record. Not who gave it | Held (H1) |
| Document-backed | "Document attached" | A file was supplied. Not that it is genuine | Later |
| Club-confirmed | "Confirmed by an admin of <club>, <date>" | A named club's admin agreed | Later |

A time saved from a pasted report is still self-reported: anyone can edit text before pasting it.

**Confirmation, decided now and built with sharing.** Nobody but the member sees a v1 passport,
so a confirmation would have no reader yet. When it is built:
1. Only levels can be confirmed, because that is what officers approve in Base Camp.
2. The member asks one club about one level, and first sees exactly what the admin will see.
3. An account whose live member row in that club has the role `admin` confirms, or declines with
   a reason. Nobody can confirm their own record, and the billing-address console session is
   refused because it carries no person.
4. Changing the path, level or date drops the confirmation. The club can withdraw it at any time.
5. The label names the club and says "admin", not "officer", and never "verified by
   Toastmasters". Whoever pays for a club is its first admin, so the label is worth as much as
   that club is.

## Who can see what

| Record | Member | Club admin | Other club accounts | Public |
|---|---|---|---|---|
| Entries, paths, levels | Read, edit, delete | No | No | No |
| Coach results (later) | Read, delete | No | No | No |
| A level sent for confirmation (later) | Yes | That one record | No | No |

There is no sharing switch in v1. When sharing comes: off by default, chosen per kind of record,
tied to one club, checked on every request. Never a list of members ordered by a number, and
never anything from a passport on the public `/r/<token>` page.

"No" means other people. We run the store and can reach it, and the policy must say so, as it
does for the Zoom email today.

Analytics carry the kind of action, `via`, and counts. Never a name, title, club, path, date or
typed text.

## Contract with AI Coach (#316)

Agreed here, built with the coach's first working analysis. V1 records do not change for it, apart
from one optional field in `meta` (`coachRead`; missing means off).

- **Subject**: `zoom:<uid>`, from the session.
- **Coach reads** `{ path: { pathId, level } | null, nextProjectId, roles: [{ role, date }],
  speeches: [{ entryId, date, title, projectId, seconds }] }`, the last 20 speeches at most. With
  no passport it gets `null` and carries on. The member turns this on with
  `coachRead`. It is off by default, because the coach passes the data to a model.
- **Coach writes** `analysis:<analysisId>` into the member's object: `{ entryId | null, at,
  metrics: { wordsPerMinute, fillerCount, pauseCount, longestPauseMs, avgSentenceWords }, focus,
  rubricVersion }`, 4 KB at most, only when the member already has a passport.
- Audio, transcripts, full feedback and judge scores stay in the coach's own store.
- The coach is the only writer of `analysis:` records and never touches entries or paths.
- "Speech trend" means time only. The archive does not store the time limits a speech was
  given, so "within time" cannot be worked out later.
- The links between the two (feedback on the next speech from the passport, completing the
  passport from a coach result) ship with the coach.

## Child issues

Drafts, not filed yet. Every page, route and link is behind one new release flag, `passport`,
off everywhere, except reading and deleting a passport that already exists (P1 AC-1, P2 AC-7). No
Pro check. Until P5 the flag is on only for test accounts.

### P1. Passport: a private store for one member's record (dark)

**Problem.** There is nowhere to keep anything that belongs to a member. Speeches are stored per
club under a typed name, and `profile:zoom:<uid>` holds timer settings.

- AC-1: Given the flag is off, when a signed-in account tries to write to its passport, then it
  gets the bare 404 that every route behind a switched-off flag gives. `GET` and
  `DELETE /api/passport` still work for an account that has a passport, and `GET` answers that 404
  for one that has none. With no session, every route answers 401.
- AC-2: Given the flag is on and no passport, when `GET /api/passport` is called, then it answers
  empty lists, says there is no passport, and stores nothing.
- AC-3: Given an entry was just saved, when the same account reads from another device, then the
  entry is there at once. The same request sent twice gives one entry.
- AC-4: Given accounts A and B, when B sends A's uid in a path, query or body, then B only ever
  reads or changes B's own passport.
- AC-5: Given a body that claims `source` or any trust level, then the claim is ignored and the
  entry reads as self-reported.
- AC-6: Given an id that is not a UUID, a role, path or project that is not in the lists, a bad
  date, text over its limit, or a 1,001st entry, then the save is refused with a reason and
  nothing changes. Until P3 fills the catalog, every project is refused.
- AC-7: Given a passport, when its owner deletes it, then the next read is the same as for an
  account that never had one.
- AC-8: Given Zoom reports an uninstall with `user_data_retention: "false"`, then the passport is
  gone, the other data is still purged if the passport delete fails, and the
  `zoom_user_data_purged` event says whether the passport was deleted.
- AC-9: Given the binding is missing, then the routes answer 503 and the rest of the site works.

**Touches.** New `worker/passport.js`, `worker/passport-store.js`, `packages/shared/pathways.js`
(ids and names); `worker/index.js`, `worker/flags.js`, `worker/user-data.js`,
`worker/zoom-webhook.js`, `wrangler.jsonc`, `docs/FEATURE_FLAGS.md`, `.factory/config.json`
(`riskHigh`). Zoom-client specs to review: `contact-capture` (covers `user-data.js`),
`meeting-polls` (covers `zoom-webhook.js`), `zoom-app-load` (covers `wrangler.jsonc`).
**Risk: high.** A shipped Durable Object migration cannot simply be reverted, and once it is on
`dev`, older branches must merge `dev` before they can deploy there.
**Out of scope.** Any page, coach records, confirmation, files, D1.

### P2. Passport: a page where a member logs speeches and roles

**Problem.** A member who wants to know what they have done has to remember it or search old
chats. Most roles leave no trace in the timer, and in-person clubs may not use it at all.

- AC-1: Given the flag is on, when a signed-in member opens `/passport`, then they see their
  entries newest first, or an empty page with one button to add the first.
- AC-2: Given the page, when the member adds an entry with a date and a role, then it is in the
  list and still there after a reload. A speech can also have a title and a time, any entry can
  have the club's name, and a role unique to the club has a typed name.
- AC-3: Given an entry, then it is labelled "You added this" and can be edited and deleted.
- AC-4: Given a save fails, then the form keeps what was typed and says it was not saved.
- AC-5: Given the page, when the member presses Download my passport, then they get a file with
  every record in it.
- AC-6: Given the page, when the member presses Delete my passport and confirms, then the page is
  empty and stays empty after a reload.
- AC-7: Given an account that has a passport, then `/account` offers Download and Delete for it,
  whether the flag is on or off.
- AC-8: Given a signed-out visitor, when they open `/passport`, then they are asked to sign in
  with Zoom and come back to it. Given the flag is off for a signed-in account, then they get the
  not-found view and `/account` has no link to the page.
- AC-9: Given any use of the page, then no analytics event holds a name, title, club, path, date
  or typed text, including automatic click capture.
- AC-10: Given a phone-width screen, then adding, editing and deleting all work.
- AC-11: Given the page, then it says no other member or club can see it, that removing the Zoom
  app can delete it, and it has Sign out.

**Touches.** New `apps/web/src/pages/Passport.jsx`; `apps/web/src/App.jsx` (`FlagGate`),
`apps/web/src/pages/Account.jsx`, `worker/index.js` (`SPA_ROUTES`, noindex),
`worker/routing.test.js`; new `e2e/web.passport.spec.js`. No Zoom-client spec.
**Risk: low.** **Out of scope.** Paths, reports, charts, anything in the Zoom app.

### P3. Passport: what is left in my Pathways level

**Problem.** Members work out before each meeting which role to take, and enter roles and dates
in Base Camp by hand. Their log can answer both.

- AC-1: Given the page, when a member picks a path, a level and the date they started it, then
  the page shows them after a reload. All 13 paths can be picked. A member can have several, with
  one marked current. A path can be removed, and its level, dates and finished levels corrected.
- AC-2: Given the current path is one of the six, then the page lists what its level needs: roles,
  series presentations and required projects, each done or still to do, and electives as one line
  with a count, such as "1 of 2". The list is shown for the current path only.
- AC-3: Given a logged role dated on or after the level's start, then its line is done. An
  earlier one does not count.
- AC-4: Given Level 5, which needs General Evaluator twice, when one is logged, then the line
  says 1 of 2.
- AC-5: Given a series presentation, then the member picks which one they gave, and it counts only
  in a level that accepts it. Levels 3, 4 and 5 each accept different Successful Club Series
  presentations.
- AC-6: Given a speech and a current path that is one of the six, then the member can name its
  project in that path, which then shows as done there. They can mark one project as next, and
  tick projects done before the passport without a date.
- AC-7: Given the member says they finished a level, then it is kept with its date and the next
  level starts the day after, so no role counts in two levels. After Level 5 the page shows
  "Reflect on Your Path", and the path is complete when that is ticked.
- AC-8: Given a legacy or vintage path, then the page shows the path and level with no list, and
  says to check Base Camp.
- AC-9: Given entries in the current level, when the member presses Copy for Base Camp, then the
  clipboard holds one line per role and series presentation with its date, oldest first. Prepared
  speeches are left out.
- AC-10: Given the list, then it says Base Camp is the official record, that the list is for the
  English version of the path, and that this site is not affiliated with Toastmasters
  International. No logo or badge appears.
- AC-11: P2's AC-9 (analytics) holds for everything added here.

Three official details the catalog must carry: Introductory Mentor also counts at Level 5
(question 10); at Level 1, Table Topics Speaker must come before the Ice Breaker, and Evaluator is
served as part of the Evaluation and Feedback project (question 12). The two Level 1 lines should
say so.

**Touches.** `packages/shared/pathways.js` (six paths' levels, projects, presentations and roles,
with tests), `Passport.jsx`, `worker/passport.js`, `e2e/web.passport.spec.js`. No Zoom-client spec.
**Risk: low** in code. The content can be wrong or go stale: the roles come from the FAQ, and the
project list from Toastmasters'
[Item 8077, Rev. 11/2024](https://content.toastmasters.org/image/upload/8077-paths-and-core-competencies.pdf).
P5 checks both before release.
**Out of scope.** Project descriptions or any Toastmasters text, lists for legacy, vintage or
translated paths, Explorations, certificates, connecting to Base Camp.

### P4. Passport: paste a timer report to save my time

**Problem.** Some timers paste the report into the club chat. The speaker can read their time
there and has nowhere to keep it.

- AC-1: Given the page, when a member pastes a report copied from the web or the Zoom app, then
  each speech is listed with its name, role and time, and none is selected. The header and breaks
  (role "Take a Break") are left out. A line with no name is listed as "No name".
- AC-2: Given a chat app that turned the tabs into spaces, or lost the one at the start of a line,
  then every speech line can still be picked and breaks are still left out.
- AC-3: Given a picked line, then a meeting role is suggested where the timing role makes it clear
  (Standard Speech and Ice Breaker: Speaker; Table Topics Speech: Table Topics Speaker; Speech
  Evaluation: Evaluator; General Evaluation: General Evaluator), and the member must choose one
  where it does not.
- AC-4: Given a picked line, then the date is today unless the member changes it, because the
  report's text has no date.
- AC-5: Given they save, then the passport shows the date, role and time as "You added this".
  Given an entry with the same date, role and time is already there, then the page says so and
  asks before adding another.
- AC-6: Given a pasted report, then it is read on the device. No request and no analytics event
  holds the pasted text, a comment or anyone's name.
- AC-7: Given text with no line it can read, then the page says so, keeps the text, and offers to
  add the speech by hand.

**Touches.** `Passport.jsx`, a reader for the copied text in `packages/shared`, with tests against
the exact text both apps copy today (`apps/web/src/components/ReportTab.jsx`,
`apps/zoom-app/src/hooks/useReportView.js`; the Zoom tests pin the header and the first four
columns, and nothing pins the web app's text), `e2e/web.passport.spec.js`. No Zoom-client spec.
**Risk: low.** **Out of scope.** Matching by name, saving several people's lines, the report image.

### P5. Passport: say what we keep, then open it to everyone

**Problem.** The privacy policy lists what we use data for as "solely" a fixed set, and a passport
is not in it. `/account` says we hold the Zoom user id, timer settings and artwork, "nothing
else", which already leaves out the Zoom email and name. Opening the passport first would make
both more wrong.

- AC-1: Given the policy, then it says what a passport holds; that no other member, club or
  visitor can see it and only we can; how long it is kept; how to download and delete it; what
  removing the Zoom app does, and that a browser still signed in stays so until Sign out or 30
  days without a visit;
  that a deleted passport can stay in recovery copies for up to 30 days; and that deleting it
  leaves the Zoom email and name, synced settings and usage counts.
- AC-2: Given `/account`, then it names everything held for the account, including the Zoom email
  and name, and the passport when there is one.
- AC-3: Given a member asks us by email, then the owner can delete that account's passport by its
  Zoom user id, with the step written down, and nobody else can. The policy's "Ask us to delete"
  line names the passport.
- AC-4: Given the six paths' lists, then the owner has checked each level against Base Camp, and
  the date is written in `packages/shared/pathways.js`.
- AC-5: Given the policy is live and the flag is opened to everyone, then an account that was
  never targeted can open `/passport`, and the home page has one link to it.
- AC-6: Given the flag is on for everyone, then PostHog shows, without names or text: accounts
  with a first entry, entries by `via`, and accounts back on `/passport` 14 to 60 days after
  their first entry.
- AC-7: Given the flag is turned off again, then after about a minute the page is gone the next
  time the site is loaded, stored passports are kept, and `/account` still offers Download and
  Delete.

**Touches.** `apps/zoom-app/public/privacy.html`, `Account.jsx`, `apps/web/src/pages/Landing.jsx`,
`docs/FEATURE_FLAGS.md`, the PostHog flag and one dashboard. The owner's delete needs a guarded
route in `worker/passport.js` and a script, because nothing outside the Worker can reach a Durable
Object the way `wrangler kv` reaches a key. Check whether the Zoom Marketplace listing's data
answers need a change. Zoom-client spec to review: `zoom-deeplink` (covers `Landing.jsx`). None
covers the policy page.
**Risk: high.** It is a promise about personal data and turns on a production flag. The owner
approves the wording and the switch.
**Do first.** The speaker-name part of #245, as its own small issue. Both apps send
`speaker_name` to PostHog, while the policy says names are not otherwise sent.

### P6. Timer: point to the passport from a copied report

**Problem.** Speakers read their time in the club chat and do not know they can keep it.

- AC-1: Given the flag is on, when a timer copies the report in the web or the Zoom app, then the
  text ends with an empty line and "Keep your time: https://www.toastmusters.com/passport". The
  link holds no name, time or id.
- AC-2: Given the flag is off or not known yet, then the text is byte for byte what it is today.
- AC-3: Given that text is pasted into the passport, then the extra line is ignored.
- AC-4: Given a signed-out speaker who follows the link from WhatsApp or from an iPhone's
  built-in browser, when they sign in with Zoom, then they come back to `/passport`. Checked on a
  real phone.

**Touches.** `ReportTab.jsx`, `useReportView.js`, `packages/shared/appLinks.js` (a production
address, like the others there), `e2e/zoom.copy.spec.js` and both apps' report tests. Zoom-client
specs to review: `club-pro-gate` and `meeting-polls` (cover `useReportView.js`), `new-look`
(covers `appLinks.js`; NL-14 says what the clipboard holds), `zoom-deeplink` (covers
`appLinks.js`). Only the text changes, not how the Zoom app copies, so Playwright can stand in
for a real Zoom run.
**Risk: low.** The cost is one more line for timers who paste the report into a spreadsheet.
**Out of scope.** The report image and the hosted report.

### H1. Held: save my time from a Pro club's shared report

A link on `/r/<token>`, labelled "From the club timer", because the server copies the time from
the club's own record. It is the first record above self-reported. It waits until clubs are
sharing reports by link; the copied text reaches any club. Known limits to settle then:
any account in a club can re-send a stored speech under the same id and change it
(`compactMeeting`), and two people can save the same row.

## Left out of v1, and what would bring it back

| Left out | Why | Bring it back when |
|---|---|---|
| Certificate or screenshot read by a vision model | Path and level are two menus, so there is little to read. Toastmasters' Protocol 4.0 tells members not to share member information or login-only content with AI tools | Typing proves to be what stops people, and the owner accepts the rule risk |
| Officer Excel export | No official source describes a current export, and it holds other members' data | A real, anonymised file has been seen |
| Confirmation by a club admin, club visibility | One needs the other, and v1 has no reader but the member | Members ask to show their passport |
| Browser extension | See the spike below | The spike says go |
| Sign-in without Zoom | A separate project | In-person members ask and cannot get in |
| Recording untimed roles from the agenda | Changes agenda import | Typing roles proves to be the obstacle |

## Base Camp spike (scope item 3)

Still open: the capture needs a real member account. No Base Camp address was called for this
plan. What public sources show:

- The epic's four candidate addresses are used by a public third-party extension for officers
  ([toastmasters-vpe-assistant](https://github.com/alc-1/toastmasters-vpe-assistant)), so an
  ordinary member may be refused.
- Another extension
  ([base-camp-companion](https://github.com/devinpearson/base-camp-companion)) reads a member's
  own data from other addresses: active courses, progress per course, and meeting role logs. The
  capture should try these first.
- Toastmasters' conditions of use exclude "data mining, robots or similar data gathering and
  extraction tools". Whether that covers Base Camp is not clear.

The capture should answer, from a member-only account:
1. Which address returns the member's own path, level, finished projects and roles?
2. Does any answer hold other members' data?
3. Are path and project ids stable enough to match our catalog?
4. Do the officer addresses refuse a member?

**Go** only if 1 is yes, 2 is no, Toastmasters has agreed in writing, and passport members ask
for it. Otherwise the epic closes this layer. V1 does not depend on it.

## How we will know

Judge 90 days after opening to everyone. These numbers are a starting guess, not from data.

- Fewer than 20 members saved anything: the problem is reach. Fix how people find it before
  adding features.
- Count members whose first entry is at least 60 days old. If at least 30% of them came back 14
  to 60 days after it, build sharing with confirmation, and the coach link.
- Below that: ask the members who stopped, and do not add layers.

## Risks

- **Reach is unproven.** People find the page from the home page, `/account` and, after P6, the
  reports timers paste. Not many timers paste reports today.
- **Typing may be too much work.** If members log once and stop, no import method would have
  saved it.
- **Sign-in may lose people.** A member who never used the timer must approve the app in Zoom
  first. Sign-in from WhatsApp's or an iPhone's built-in browser is untested until P6.
- **Toastmasters' marks need written permission.** Path and project names appear as plain text
  with a "not affiliated" line. That lowers the risk and does not remove it.
- **A web session outlives an uninstall.** `/api/me` renews the 30-day cookie, so a browser used
  at least once a month stays signed in and could write a new passport after a purge. Synced
  settings have the same gap today.
- **The wrong person can be signed in.** On a shared laptop the last member stays signed in, and
  the Zoom app's sign-in link signs in whichever browser opens it within a minute. Both exist
  today. A private record makes them matter more, so the page has Sign out.

## Questions for the owner

Each has a default. Approving the plan accepts the defaults.

1. **Is this v1 scope right**, with vision reading, the Excel import and officer verification left
   out? Default: yes.
2. **Is the passport free?** Default: yes, for every signed-in Zoom account. The member is not the
   one who pays for a club.
3. **One Durable Object per member, not D1?** Default: yes. It does not wait for #244.
4. **Show path and project names as plain text?** Default: yes, with the "not affiliated" line.
   Without them P3 cannot ship.
5. **Add one line about the passport to every copied report (P6)?** Default: yes, after P5.
6. **Delete the passport when someone removes the Zoom app and Zoom says not to keep data?**
   Default: yes, as for settings, with a clear line on the page.
7. **Base Camp capture: now, later or not at all?** It needs your own member account. Default:
   later, as its own issue, because v1 does not need it and Toastmasters' terms are unclear.

## Epic acceptance

| Item | State |
|---|---|
| Probe capture reviewed, findings recorded | Open. Public findings are above; the capture waits for question 7 |
| V1 scope picked, with trust levels | In this plan, waiting for approval |
| Member identity shared with the AI Coach epic | In this plan, waiting for approval |
| Child issues filed | Drafted above, filed after approval |
