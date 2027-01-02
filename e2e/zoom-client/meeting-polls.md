---
id: meeting-polls
title: Meeting polls (Best Table Topics Speaker, Best Speaker, Best Evaluator)
status: stale
covers:
  - apps/zoom-app/src/App.jsx
  - apps/zoom-app/src/components/NavTabs.jsx
  - apps/zoom-app/src/components/PollTab.jsx
  - apps/zoom-app/src/components/PollVote.jsx
  - apps/zoom-app/src/components/ReportTab.jsx
  - apps/zoom-app/src/components/TimerStage.jsx
  - apps/zoom-app/src/hooks/useLiveTimer.js
  - apps/zoom-app/src/hooks/useReportView.js
  - apps/zoom-app/src/b/NewLookShell.jsx
  - apps/zoom-app/src/b/TopBar.jsx
  - apps/zoom-app/src/utils/zoomSdk.js
  - packages/shared/club.js
  - packages/shared/clubArchive.js
  - apps/zoom-app/src/hooks/usePollsAccess.js
  - packages/shared/polls.js
  - packages/shared/reportImage.js
  - worker/club-meetings.js
  - worker/club-poll-template.js
  - worker/club-share.js
  - worker/poll-room.js
  - worker/polls.js
  - worker/polls-zoom.js
  - worker/zoom-webhook.js
automated:
  - worker/polls.test.js
  - worker/polls-zoom.test.js
  - worker/club-poll-template.test.js
  - packages/shared/__tests__/polls.test.js
  - apps/zoom-app/src/components/PollTab.test.jsx
  - packages/shared/__tests__/storage.test.js
  - apps/zoom-app/src/components/TimerStage.test.jsx
  - e2e/zoom.meeting-polls.spec.js
needs:
  - dev deployed (this branch, `npm run cf:deploy:dev`)
  - FLAGS_FORCE "1,new_look=0" on dev for MP-01…MP-19 and MP-21…MP-23, so `polls` (and `polls_zoom`, for MP-13) is on in today's panel; FLAGS_FORCE "1" for MP-20, with both devices on design B ("Try the new look" first: it is opt-in until January 30)
  - Zoom account A on Pro, host of the test meeting, an editor of a dev club (club-member record)
  - Zoom account B, a second participant on another computer, on the free plan
  - a guest device with `defaults write ZoomChat enableGuestModeTesting true`, Zoom restarted (MP-17)
  - a scheduled (not instant) test meeting for MP-13, MP-14 and MP-18
  - the Debug Panel's SDK Status (as CC-00) shows sendMessageToChat, getMeetingContext, sendAppInvitationToAllParticipants, authorize, onAuthorized and promptAuthorize granted
  - ENTITLEMENT_ENFORCE "1" on dev for MP-01 only (ask first; revert after)
verified_at: 63c7ec4
verified_on: 2026-11-28
---

# Meeting polls (Best Table Topics Speaker, Best Speaker, Best Evaluator)

Issue #80. A Pro organizer builds a ballot from this meeting's timed speakers, opens it,
invites everyone into the app to vote with their verified Zoom identity (the web link
`/vote/<id>` is the backup), closes it and reveals the winners on the sidebar, the Stage,
the Report tab, the report image and the shared `/r/` page. A host can also create it as a
native Zoom poll, whose results the Worker fetches after the meeting. Unit and Playwright
tests prove the logic, the Worker's checks and the UI in a plain browser. Only the real
client proves the SDK bridge (chat, invite, meeting context, authorize), the real Zoom
identities of a second participant and a guest, Zoom's own poll window and the
meeting.ended webhook.

## Purpose
Catches a poll that cannot be opened from inside Zoom, a voting link that points at the
`zoom.` host (which routes every path to the sidebar app), a chat post or invite that
fails silently, a vote counted twice for one Zoom account, a guest who cannot vote, a free
plan that can run a poll or cannot vote, winners that never reach the Stage, the Report
tab or the club archive, and a native poll whose results never come back after the meeting.

## Steps

### MP-01 · auto · A free plan sees the setup locked, and can still vote
Do: with ENTITLEMENT_ENFORCE "1", sign in as a free account, open the app, click the POLL tab.
Expect: the POLL tab sits after REPORT, greyed, with a small lock, as the Sounds button is while locked; hovering it says why. Clicking it still opens the tab. Above the setup: "Running a poll is a Pro feature. Voting is free: anyone in the meeting can vote in a poll someone else opens. Upgrade to Pro", and Upgrade to Pro opens the upgrade modal. The setup (categories, roles, candidates, Open poll) shows greyed out and takes no clicks, as the Sounds controls do while locked. (That Upgrade is the POLL tab's own: since #160 the footer's Pro slot reads "Upgrade to Pro" too.)
Evidence: `upgrade_prompt_shown` with `source: "polls"` in PostHog; a direct `POST /api/polls` with this session answers 402 `upgrade_required`.
Seen 2026-12-09 (feat/pro-gating 4f06587 on dev, FLAGS_FORCE "1,new_look=0"): on machine B as a free guest (Windows) the POLL tab sits greyed with the lock ("POLL 🔒"); on A (Mac, Pro through the dev club) it is plain. Evidence and setup notice not re-checked in that run. Log: test-runs/2026-12-09-cc10-pro-card-sets/run.md.

### MP-02 · auto · The ballot is built from this meeting's timed speakers
Do: as A, time two Table Topics speakers (Bob, Carol, then Bob again) and one Standard Speech (Alice), then open the POLL tab.
Expect: three categories, Table Topics Speech, Standard Speech, Table Topics Evaluation; Table Topics lists Bob, Carol (once each, in timing order); Standard Speech lists Alice; Table Topics Evaluation shows three empty slots.
Evidence: `toastmaster_reports` in localStorage holds the four speeches; screenshot of the POLL tab.

### MP-03 · auto · Categories, candidates and a new role
Do: add a category, set its role to a custom role, rename a candidate, add one, remove one, remove the category; then choose "New role…" in a category's role select, name it "Humorous Speech Contest" and add it.
Expect: each edit shows at once; the new role becomes that category's role and appears in the LIVE tab's role list with the default custom rules.
Evidence: `toastmaster_role_rules` gains "Humorous Speech Contest"; `role_added` in PostHog.

### MP-04 · human · The voting link is posted to the meeting chat
Do: with "Post the voting link in the meeting chat" on, click "Open poll". The user confirms the chat message (it sends a message to the meeting).
Expect: the sidebar shows `https://www.timer-dev.simple-tech.app/vote/<id>` with Copy link; the meeting chat shows the same link once. With it off, nothing is posted and Copy link still shows; turned off, it stays off after ⋯ → Refresh app, until Report → Clear starts the next meeting. Copy link says "Link copied." and `pbpaste` shows the link.
Evidence: `POST /api/polls` 201 in the Worker log; `poll_opened` in PostHog; screenshot of the chat.

### MP-05 · human · A second device votes through the link
Do: on a phone or another browser with no Zoom sign-in, open the link, pick a candidate, submit; then reload and try to vote again in the same category.
Expect: the ballot shows the names and labels, no counts, and the "one vote per device" note; the first vote says thanks; the second is refused ("already voted").
Evidence: Worker log `POST /api/polls/<id>/votes` 200 then 409; `poll_vote_cast` with `path: "link"`.

### MP-06 · auto · Only the owner sees counts, and they update
Do: keep the POLL tab open on A while MP-05 votes arrive; then request `GET /api/polls/<id>/results` with B's session and with none.
Expect: A's counts update within about 5 s, with an "in Zoom / guest / link" split; B gets 403, no session gets 401.
Evidence: Worker log of the 5-second results reads; the two refused requests.

### MP-07 · auto · Close and reveal
Do: as A, click "Close poll".
Expect: each category shows only its winners; a tie shows every tied name; a category with no votes says "No votes". Votes after closing are refused.
Evidence: `POST /api/polls/<id>/close` 200; `poll_closed` in PostHog; `toastmaster_poll_results` in localStorage holds the winners.

### MP-08 · auto · The winners on the shared Stage
Do: as A, click "Show on Stage", switch the LIVE tab to Stage mode and share it to the meeting; then go back to the POLL tab and click "Hide from Stage"; show them again and click "New poll".
Expect: the shared Stage shows the winners panel over the artwork, as seen from B's screen; nobody else's Stage changes. Back on the POLL tab (now at setup), a "The poll winners are on the Stage" bar offers "Hide from Stage", which takes the panel off at once; a new poll starts with no winners up.
Evidence: screenshot from B's machine, or from A's share preview.

### MP-09 · auto · Results on the Report tab and in the club archive
Do: on A (a club device), open the REPORT tab after MP-07; then read the meeting from the club archive.
Expect: the Report tab shows a results card with each category's winners; `GET /api/club/meetings/<meetingId>` returns them under `polls`, before and after the meeting is compacted.
Evidence: Worker log `POST /api/club/meetings/<meetingId>/polls` 200, its body only `{pollId}` (the Worker reads the counts from the poll's room); KV key `poll:<clubId>:<meetingId>:<pollId>`. The same POST with B's session answers 403.

### MP-10 · auto · An editor publishes the ballot setup to the club
Do: as A (editor), click "Publish to club"; on a member device of the same club, reopen the app so the club refreshes.
Expect: the member's POLL tab starts from the published categories.
Evidence: `PUT /api/club/poll-template` 200 and the club's `ver` bumped; `toastmaster_club_poll_template` on the member device.

### MP-11 · auto · A member edits for one meeting only
Do: on the member device, rename a candidate and open a poll.
Expect: the club template and the member's stored copy are unchanged; the member sees no "Publish to club" button.
Evidence: `toastmaster_club_poll_template` byte-identical before and after; no `PUT /api/club/poll-template` from the member.

### MP-12 · auto · A personal template syncs
Do: as a Pro account with no club, click "Save as my template"; open the app on a second device signed in to the same account.
Expect: the second device's POLL tab starts from the saved categories.
Evidence: `toastmaster_poll_template` in the `/api/profile` PUT body and on the second device.

### MP-13 · auto · No native Zoom poll in the POLL tab
Do: as A (host) with FLAGS_FORCE turning `polls_zoom` on, open a poll.
Expect: no "Create as Zoom poll" button and no Zoom authorization prompt. (Retired 2026-11-28 after comparing with Polly: the native poll needed Zoom Pro, a scheduled meeting and in-client OAuth; voting stays in the app and on the link. The Worker code stays dark behind `polls_zoom`.)
Evidence: no `POST /api/polls/zoom` in the Worker log; screenshot of the open poll.

### MP-14 · auto · Retired: the native poll is no longer created
Do: nothing; kept so run logs that name MP-14 still resolve.
Expect: see MP-13. The native poll's Worker path is covered by `worker/polls-zoom.test.js` only.
Evidence: none needed.

### MP-15 · human · The open poll is found in the meeting, and "Invite everyone" reaches B
Do: as A, click "Invite everyone". While Zoom's "Toastmasters Timer wants to send an invitation to all meeting participants" prompt is open, wait at least 15 s (longer than the SDK's old 10 s limit, #197) and try the button again; then choose Don't allow. Click "Invite everyone" again, wait at least 15 s, and choose Allow. On B (machine B, or the user on another computer), open the invitation.
Expect: while the prompt is open, A's panel says "Zoom is asking you to allow the invitation. Look for its prompt in the meeting window and choose Allow." and the button reads "Waiting for Zoom…", greyed out, and does nothing when clicked (no second prompt, no warning). Don't allow: the line goes, the button reads "Invite everyone" again, and the panel shows "Could not send the invitation. Use Zoom's Share button at the top of this panel, or copy the link." Allow: the panel shows "Invitation sent." and Zoom says it invited everyone. B's app opens on LIVE with "A poll is open in this meeting. Vote now", which opens the POLL tab on the ballot; A's own app shows no "Vote now" on any tab, and A's POLL tab keeps the open poll with its counts and Close (the Worker says whose poll it is from the session, not from A's device).
Evidence: one `poll_invite_failed` (`reason: "error"`, Zoom's `code`, `seconds` ≥ 15) for Don't allow and one `poll_invite_sent` (`seconds` ≥ 15) for Allow in PostHog, with no message or URL in either; B's `POST /api/polls/current` 200 with `mine: false`, A's with `mine: true`.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app, dev 67fc2856 with FLAGS_FORCE "1,new_look=0"): the invitation reached B only after Allow on Zoom's prompt, which opens mid-window; B opened it, saw Vote now on LIVE, and the banner opened the ballot. No `poll_invite_sent` reached PostHog for this run, and the event has never been recorded in this project. Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.
Run 2026-12-07 (fix/poll-owner ec9081b; machine B = Windows Zoom as account B, a guest of the dev app; dev eecab05e with FLAGS_FORCE "1,new_look=0"): passes twice, with A as meeting host and with A a plain attendee after "Make host" gave B the host role. A saw no "Vote now" on any tab, also after its saved copy of the poll was removed and the app reloaded, and its POLL tab picked the poll back up (link, counts, Close). B's current answer, read on B's page, was `mine: false` with no url. A second press while Zoom's prompt was open showed the "Could not send the invitation" warning; Allow then sent the invitation. Dev had no PostHog key (built in a worktree), so `poll_invite_sent` was not checked. Log: test-runs/2026-12-07-poll-owner-hosts-guests/run.md.
Run 2026-12-20, A's half only (fix/197-poll-invite-pending b35ffb9 on dev 72f6c11b, with the debug panel and the PostHog key; A = Zoom for Mac, the host, alone in the meeting; machine B offline): passes. Zoom prompts even with no one else in the meeting. While the prompt was open the panel showed the waiting line and the greyed "Waiting for Zoom…" button, and a press at 22 s did nothing. Don't allow at 34 s showed the Share-button warning and `poll_invite_failed` `{reason: "error", code: "10017", seconds: 34}`. Allow at 20 s showed "Invitation sent." about 1.5 s later and `poll_invite_sent` `{seconds: 20}`, the first one recorded in this project. B's half not run. Log: test-runs/2026-12-20-197-poll-invite-pending/run.md.
Run 2026-12-21, B's half (0a35623 + origin/dev 4c5c16c on dev cb253b67, FLAGS_FORCE "1,new_look=0,polls_zoom=0" for the run; A = Zoom for Mac, host; B = Zoom for Windows as account B, an attendee now authorized for the dev app, so not a guest): passes.
- Invite everyone showed A's waiting line. Allow at 18 s showed "Invitation sent." and `poll_invite_sent` `{seconds: 18}`.
- B got Zoom's invitation card ("Shuhao Zhang邀请你使用Zoom App", Ignore/Open). Open started B's app on LIVE with "A poll is open in this meeting. Vote now".
- B's `POST /api/polls/current`, read on B's page, answered 200 `{mine: false}` with no url or visibility. Vote now opened the ballot.
- B's vote (Carol) reached A's counts ("in Zoom 1"). A's LIVE showed no "Vote now". After Close, both showed the winners.
- A's own answer was not read: Zoom for Mac has no DevTools.

Log: test-runs/2026-12-21-197-mp15-b-half/run.md.

### MP-16 · human · A second participant votes inside Zoom, once per account
Do: on B, vote in one category; then try the same category again from B's account on another device.
Expect: the first vote says "Thanks, your vote is in" with no counts, then "The winners show here when the poll closes" (the default visibility); the second is refused. A's split counts it under "in Zoom".
Evidence: Worker log votes 200 then 409, then `GET /api/polls/<id>/outcome` every 5 s; `poll_vote_cast` with `path: "zoom"`.

### MP-17 · human · A guest votes
Do: on the guest device (Guest Mode Testing on), join the meeting as a guest and open the app.
Expect: the guest finds the poll and votes; A's split counts it under "guest".
Evidence: `poll_vote_cast` with `path: "guest"`.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app): B voted from its app; A's split read "guest 1" and PostHog has `poll_vote_cast` `path: guest`. Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.
Run 2026-12-07 (fix/poll-owner ec9081b; machine B = Windows Zoom as account B, a guest of the dev app; dev eecab05e with FLAGS_FORCE "1,new_look=0"): B voted in both polls, once as an ordinary participant and once as meeting host; A's split read "guest 1" each time. Log: test-runs/2026-12-07-poll-owner-hosts-guests/run.md.

### MP-18 · auto · Retired: native poll results after the meeting
Do: nothing; kept so run logs that name MP-18 still resolve.
Expect: see MP-13. Fetching native results after `meeting.ended` is covered by `worker/polls-zoom.test.js` only.
Evidence: none needed.

### MP-19 · auto · The report image and the shared page show the winners
Do: on A (club device), after MP-07, use "End meeting & share", then open the `/r/` link and the downloaded image.
Expect: both list each category with its winners (ties joined, "No votes" for an empty one); a meeting without a poll looks as before.
Evidence: the `/r/<token>` HTML; the PNG from `/api/club-assets/<clubId>/r-<token>-full.png`.

### MP-20 · auto · Design B has the same POLL tab and vote banner
Do: with FLAGS_FORCE "1" (so `new_look` is on), reopen the app as A and as B and press "Try the new look" on each (today's panel is the default until January 30); open a poll as A.
Expect: the top row reads Agenda, Timer, Report, Poll on one line at the sidebar's width; A's Poll tab is the same setup as MP-02; B sees "Vote now" under the top row and votes from it. When A closes that poll and opens another, B, left on Poll, gets the new ballot there within about 15 s.
Evidence: screenshot of both panels; `tab_viewed` with `tab_name: "poll"` and `look: "b"`; B's `poll_vote_cast`.
Run 2026-11-28 (factory/160 c5fe7f9, dev 337875ad with FLAGS_FORCE "1", A only): the top row read Agenda,
Timer, Report, Poll on one line with no Pro chip, and A's Poll tab showed the setup above the three-column
footer. B's half and opening a poll not run: a second computer, and Open poll posts in the meeting chat.
Log: test-runs/2026-11-28-160-patron-coffee-link/run.md.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app, dev 0ba71d7b with FLAGS_FORCE "1"): B's half passes: the same one-line top row on B, "Vote now" under it, B's vote counted as guest; A's `tab_viewed` `tab_name: poll`, `look: b`. B's `poll_vote_cast` is in PostHog (server-side). Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.

### MP-21 · human · Voters see the winners when A closes (default visibility)
Do: with "Who sees the results" left at "Everyone, once you close the poll", A opens a poll; B votes in Zoom and a phone votes on the link; A clicks Close poll.
Expect: within about 5 s B's POLL tab shows "Winners" with each category's names (no counts), B's banner reads "The poll results are in" if B is on another tab, and the phone's `/vote/<id>` page shows the winners after its vote and on reload.
Evidence: B's and the phone's `GET /api/polls/<id>/outcome` 200 with `winners`; no `counts` in them.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app; the phone was a second browser): passes. B, on LIVE, got "The poll results are in" 3 s after Close; both outcome bodies had `winners` and no `counts`. Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.
Run 2026-12-07 (fix/poll-owner ec9081b; machine B = Windows Zoom as account B, a guest of the dev app; dev eecab05e with FLAGS_FORCE "1,new_look=0"): B, on POLL, showed the winners about 4 s after each Close; the `/vote/<id>` page of the second poll read "This poll is closed — Winners". Log: test-runs/2026-12-07-poll-owner-hosts-guests/run.md.

### MP-22 · human · Live and private visibility
Do: A opens a poll with "Everyone, live while voting"; B votes; then A opens another with "Only you"; B votes; A closes both. B stays on the POLL tab from the first ballot to the last.
Expect: live: B sees "Live results" with counts updating, then the winners. Private: B only sees "Thanks, your vote is in", before and after Close; the link page says the results are with whoever ran the poll. Each new poll's ballot replaces the last one's view on B's POLL tab within about 15 s of A opening it, without B leaving the tab (#196).
Evidence: `GET /api/polls/<id>/outcome` bodies: `counts` for live, neither `counts` nor `winners` for private.
Run 2026-12-06 (d75bfe4 = dev ffe8224 + test tooling; machine B = Windows Zoom as account B, a guest of the dev app): passes, live counts on B followed a link vote without a reload. Each new poll was found only after B left the POLL tab: a voter who stays on POLL after a close is not told about the next poll (the 15 s check runs only on other tabs). Log: test-runs/2026-12-06-machine-b-guest-steps/run.md.

### MP-23 · auto · The POLL tab points at Zoom's Share button
Do: as A, open a poll.
Expect: under the buttons, "People who don't see the poll can open it from Zoom's Share button at the top of this panel → All participants". If "Invite everyone" fails, the toast names the Share button too.
Evidence: screenshot of the open poll.

### MP-24 · auto · Before polls are out, the POLL tab is there, locked: coming soon
Do: with FLAGS_FORCE "1,polls=0" (and again with "1,pro=0"), open the app as a Pro account and click POLL, in both looks.
Expect: the POLL / Poll tab sits after REPORT anyway, greyed with a small lock (hover: "Hold tight! Polls are coming soon."). It reads "Hold tight! Polls are coming soon.", with no Upgrade to Pro, and the setup shows greyed out and takes no clicks. No "Vote now" banner shows: until polls are out the panel does not ask the Worker for an open poll. The guided tour still rings the tab ("Poll, at the end").
Evidence: screenshots; a direct `POST /api/polls` with this session answers 404 while `polls` is off.


Run 2026-12-16, Mac only (dev 5e028e6 with the debug panel, Zoom for Mac; log: test-runs/2026-12-16-pro-release-check-mac/run.md; machine B steps deferred to the PC run): MP-03 (in part), MP-04 (the chat box unticked: nothing posted, link and Copy link shown), MP-05 through the in-app browser pane as the second device (vote 200, then 'You already voted from this device.' 409), MP-06 (A's counts within 5 s with the in Zoom / guest / link split; no session → 401), MP-07, MP-09 (A's half: Report card, `poll:<club>:20261216:<id>` in KV), MP-10 (A's half: `club-poll-template` written, club ver +1), MP-13, MP-20 (A's half), MP-23 and MP-24 (both looks, pro off) passed. MP-02: the dev club has a published one-category template (ChairToast3) and no Table Topics/Standard Speech roles, so the ballot opened from the template; switching the category to Tech Tip filled Bob, Carol once each in timing order, so the fill logic holds. MP-19 passed with a finding: the /r/ page lists both of the meeting's polls, the share image only the last one. MP-08 inconclusive on one machine. B's steps (MP-01, MP-06 B's 403, MP-11, MP-15 to MP-17, MP-21, MP-22) and MP-04's chat half (sends a message) not run.


Run 2026-12-17, the machine B half (dev 5e028e6, the committed build; A = Zoom for Mac, B = Zoom for Windows, a guest of the dev app; log: test-runs/2026-12-17-pro-release-check-pc/run.md): MP-01 (B free: POLL🔒, 'Running a poll is a Pro feature. Voting is free…', setup greyed, Upgrade to Pro opens the guest Upgrade dialog; `upgrade_prompt_shown` `polls`; the direct 402 not checked), MP-15 (Invite everyone: a second press while Zoom's prompt was open showed 'Could not send the invitation…'; Allow sent it; B found the poll and LIVE showed 'A poll is open in this meeting. Vote now'), MP-17 (B voted as a guest: A's split 'guest 1'; `poll_vote_cast` `guest`) and MP-08 (Show on Stage → 'The winners are on the Stage…' toast and Hide from Stage; the Full-Screen stage showed the winners over the art; Screenshare → B's screen showed it; back on POLL at setup the 'The poll winners are on the Stage.' bar, and Hide from Stage removed it) passed. `poll_invite_sent` is still never recorded (#197). MP-16 needs B to approve the dev app: not possible on dev. Seen: closing the Full-Screen stage left A in Timer Only, not Timer + Camera.

## Not covered
- Reviewed against #384 (`fix/384-custom-time-during-speech`, 2027-01-01): a Custom time changed during the speech applies to it
  and no longer stops the clock, in `useLiveTimer.js`, and a preview swatch puts a time typed right before it on the clock. Nothing about
  polls or the chat calls changes;
  no step moves. timer-core TC-33 covers it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against #379 (`fix/379-custom-times-stay`, 2027-01-01): times set by hand for the Custom role stay after a tab visit, in `useLiveTimer.js`.
  Nothing about polls or the chat calls changes;
  no step moves. timer-core TC-32 and new-look NL-34 cover it, `LiveTab.customTimes.test.jsx` stands in. Not rerun.
- Reviewed against one time format (`fix/348-shared-time-format`, 2027-01-01, #348): `useLiveTimer.js` reads
  min:sec or seconds from the shared setting instead of a copy of its own. It only says how times are typed: nothing about polls or the chat calls changes;
  no step moves. `e2e/zoom.time-fields.spec.js` and `e2e/zoom.new-look.spec.js` ("… together (#348)") stand in. Not rerun.
- Reviewed against the camera size read from `config()` (`Shuhao/count-up-is-the-wrong-size-on-the-video-when-the`, 2026-12-30, #346): in `zoomSdk.js` only what
  is done with the camera size in `config()`'s reply changes. Nothing about polls or the chat calls does; no step moves. Not rerun.
- Reviewed against naming the clicked control (`Shuhao/analytics-capture-which-control-rage-clicks-hit`, 2026-12-29, #255): the tabs, POLL among them, get a
  `data-ph-capture-attribute-control` attribute, which only posthog-js reads. Nothing on screen, no
  handler and no SDK call changes; no step moves. `e2e/zoom.click-capture.spec.js` stands in. Not rerun.
- Reviewed against the count-up's size buttons (`Shuhao/time-fields-and-count-up-size-buttons-take-too-m`, 2026-12-30, #335): in `zoomSdk.js` and
  `useLiveTimer.js` only the count-up's step and largest size change. The poll, its chat link and the Stage's winners are untouched; no
  step moves.
- Reviewed against the colour benchmark (`feat/color-bench`, 2026-12-21, #266): `zoomSdk.js` adds `addOverlayTimingListener` (the timing events also go to listeners) and `setReadoutLaneOverride` (null by default, so `readout_lane` decides as before). Only the dev-only bench panel calls them, and it exists only in a build with `VITE_ENABLE_COLOR_BENCH=true`. No SDK call changes what it is given or when; no step moves. Stood in for by `zoomSdk.test.js` ("the readout's own lane (#266)": the override and the listener) and `colorBench.test.js`.
- Reviewed against the old colour that came back over a new one (`fix/old-colour-back-after-slow-push`, 2026-12-23): only the redraw of a card already up. Chat, invite,
  meeting context and the winners panel are untouched; no step moves.
- Reviewed against the time that stood still after the app was hidden (`fix/time-stops-after-app-hidden`, 2026-12-23): only the redraw of a card already up, once the
  app is shown again. Chat, invite, meeting context and the winners panel are untouched; no step moves.
- Reviewed against the time that stood still after Don't Allow (`fix/video-time-freeze-after-refusal`, 2026-12-23): the eraser and RESET
  only. Chat, invite, meeting context and the winners panel are untouched; no step moves.
- Reviewed against the eraser's message after a refusal (`fix/eraser-refusal-message`, 2026-12-23): only taking our
  own card, count-up or background off reads Zoom's error codes differently. "Invite everyone" already read Zoom's code as text; no step moves.
- Reviewed against the two fixes around Zoom's open prompt (`fix/overlay-prompt-gaps`, 2026-12-23): the video overlay's queue and the
  display mode only. Chat, invite, meeting context and the winners panel are untouched; no step moves.
- Reviewed against the card picked after Zoom's prompt (`fix/mode-switch-colour-after-prompt`, 2026-12-23): `setOverlayMode` and the Live tab's
  mode switch only. Chat, invite, meeting context and the winners panel are untouched; no step moves.
- Reviewed against `fix/uninstall-event-person` (2026-12-21, `worker/zoom-webhook.js` and its tests): only the `app_deauthorized` branch changes, in what it sends to PostHog (`zoom_app_uninstalled` on `zoom:<uid>` with `user_data_retention` and `purge_requested`, plus `zoom_user_data_purged` after a purge). The webhook's answers, the meeting events and the poll cleanup are unchanged, so no step moves; `worker/zoom-webhook.test.js` ("records the uninstall on the user's own person…", "purges the profile…") stands in.
- Invite everyone waits for Zoom's Allow prompt (`fix/197-poll-invite-pending`, 2026-12-20, #197):
  the SDK gives every call 10 s unless told otherwise, and drops a late answer, so an Allow after
  10 s sent the invitation while the panel warned it had failed, and `poll_invite_sent` was never
  recorded. `inviteAllParticipants` in `zoomSdk.js` now calls
  `callZoomApi('sendAppInvitationToAllParticipants', undefined, 120000)` and answers sent /
  failed (Zoom's code) / timeout / unavailable; the POLL tab shows "Zoom is asking you to allow
  the invitation…" with the button off until Zoom answers, and records `poll_invite_sent` or
  `poll_invite_failed` (reason, code, seconds). MP-15 says so. Stood in for by
  `e2e/zoom.meeting-polls.spec.js` "Invite everyone inside Zoom (#197)" (Allow and Don't allow,
  Chromium and WebKit), six `PollTab.test.jsx` tests ("Invite everyone (#197)") and five
  `zoomSdk.test.js` tests ("inviting everyone into the app (#197)"). MP-15's real run on
  2026-12-20 (Zoom for Mac) settled what the tests can't. Zoom answers Don't allow with code
  10017 and Allow at once, so the 120 s limit only matters for a prompt left open. B's half
  ran on 2026-12-21 (Zoom for Windows): B got the invitation after Allow, opened the app on
  Vote now and voted.
- Reviewed against the mode-switch fix on the same branch (2026-12-22, #266): switching away from
  Timer + Camera now takes effect inside the removal's own turn, so when the user declines Zoom's
  prompt no count-up push held back behind it is left standing on the video. Nothing here
  switches modes; no step moves.
- Reviewed against the count-up's own lane (`fix/266-readout-lane`, 2026-12-19, #266): the `zoomSdk.js` change is when the count-up's foreground push runs beside a card change, behind the `readout_lane` flag. Polls and their authorize code are untouched; no step moves.
- Reviewed against the performance timings (`feat/perf-timings`, 2026-12-17): the `zoomSdk.js` and `useLiveTimer.js` changes are overlay timing only (FINISH/RESET/eraser timing, readout lag, where each card image came from, Zoom's background check and reads, call errors, the client version). Polls and their authorize code are untouched; no step moves.
- The next poll on the POLL tab (`fix/poll-tab-next-poll`, 2026-12-12, #196): a voter left on POLL
  after a poll closed never saw the next one, because the ballot asked `POST /api/polls/current`
  once, on mount, and the 15 s check ran only in the banner, off the tab. `PollVote.jsx` now asks
  on mount and every 15 s while the tab is open. A different poll replaces the view (ballot,
  "voted" or winners); the same poll leaves it as it is, choices included; a vote being sent
  finishes first. MP-20 and MP-22 say so. Panel logic only: the request and its `getAppContext`
  read are the ones the banner already makes every 15 s off the tab, so not run in Zoom. Stood in
  for by `e2e/zoom.meeting-polls.spec.js` "a voter left on the POLL tab gets the next poll without
  leaving it" (both looks, Chromium and WebKit) and five `PollTab.test.jsx` tests ("a voter who
  stays on the POLL tab (#196)").
- Reviewed against `fix/in-client-code-exchange` (2026-12-10): `requestZoomAuthorizeCode` now also
  returns `redirectUri` (Zoom's `onAuthorized` echo, else the page address) and contact capture
  posts it. The native Zoom poll (MP-13, MP-14) ignores the extra field and is retired and dark
  (`polls_zoom` off, its scopes no longer submitted). No step changes; not rerun.
- Reviewed against the badge repaint (`fix/badge-after-reload`, 2026-12-10): `useLiveTimer.js` now watches the club badge (the `pro` flag, the club and its logo) and, when it changes under a card already on the video, calls `repaintClubBadge` in `zoomSdk.js`, which waits for any push in flight and repaints only a stale badge: the filter frame in Timer Only, the foreground layer in Timer + Camera, never the background. Polls draw nothing on the video, so no step moves. The badge's own steps, the reload included, are in [club-badge-video](club-badge-video.md).
- Reviewed against step A1 (`feat/zoom-home-url-both`, 2026-12-09): `worker/polls-zoom.js` exchanges its code with the Home URL the app was loaded from (`zoomAppHomeUrl`). The native Zoom poll stays retired in the UI (MP-13), so no step moves; `worker/auth.test.js` covers the choice of host.
- Reviewed against the custom-card hold (`feat/pro-gating` c9adb3c, 2026-12-09): `useLiveTimer.js` also re-pushes the card when the load-time hold on a custom set ends (`customCardSetsPending`, at most 4 s). Only a device with a custom card set chosen sees a difference (Classic for about a second at load); no step here uses one, so no step moves. `cardImages.test.js` and club-card-sets CC-10 cover it.
- Reviewed (`feat/pro-list-club`, 2026-12-09): the POLL tab itself is now locked the way the Sounds button is
  (`NavTabs.jsx`, `b/TopBar.jsx`): greyed, a small lock, the reason as its tooltip, and it still
  opens; a Pro user sees it plain. MP-01 and MP-24 say so. `ReportTab.jsx` gains a locked "With
  Pro, every speech is saved to your club's history" offer for a free plan with a speech and no
  archive; MP-09 runs on a club device and does not see it. `useLiveTimer.js` only re-pushes the
  card when custom card sets lock or unlock ([club-card-sets](club-card-sets.md) CC-10); no poll
  step moves. Panel UI only, not run in Zoom: `e2e/zoom.pro-gating.spec.js` stands in, in
  Chromium and WebKit ("the POLL tab is greyed with a lock for a free plan, still opens…", "the
  Poll tab is greyed with a lock…", "the club archive shows on the Report tab, locked…"), with
  `NavTabs.test.jsx` and `b/TopBar.test.jsx`.
- The POLL tab for everyone, locked like Sounds (`feat/polls-locked`, 2026-12-08, the owner's call):
  `NavTabs.jsx` and `b/TopBar.jsx` always show the tab, and `App.jsx` and `b/NewLookShell.jsx`
  always render it. Running a poll needs the `polls` flag and Pro (`hooks/usePollsAccess.js`, the
  same rule the Worker applies). Anyone else gets the setup greyed out under "Hold tight! Polls are
  coming soon." (before polls or Pro are out) or "Running a poll is a Pro feature… Upgrade to Pro".
  MP-01 is reworded and MP-24 is added. The "Vote now" banner stays behind `polls`: it asks the
  Worker every 15 s, and until polls are out nobody can open a poll. Panel UI only, so it is not
  run in Zoom; `e2e/zoom.meeting-polls.spec.js` stands in, in Chromium and WebKit ("is there with
  the polls flag off too, locked like Sounds", "locks the setup on the free plan behind Upgrade to
  Pro, greyed out"), with `PollTab.test.jsx` and `usePollsAccess.test.jsx`.
- Reviewed against Pro, explained (`feat/pro-help`, 2026-12-08): The Agenda tab gains `data-tour="agenda-tab"` (`NavTabs.jsx`, `b/TopBar.jsx`). The Pro sheet's "Open" on Meeting polls switches to the POLL tab. The Pro tour that starts by itself waits for the Timer/LIVE tab, so it never takes an organizer off a running poll (`e2e/zoom.meeting-polls.spec.js` caught the first draft doing exactly that). The POLL tab, its banner and every MP step are untouched; [pro-help](pro-help.md) PH-01 covers the Open button. Reviewed again after the review fixes: the Pro tour also counts a start from the sheet, waits for any full-panel overlay or open menu, and a refused code alerts once. Still no step moves.
- Reviewed against the Poll tab in the tour (`fix/tour-poll-voice-gap`, 2026-12-08):
  `components/NavTabs.jsx` and `b/TopBar.jsx` give the POLL / Poll tab a `data-tour="poll-tab"`
  mark, so the guided tour can ring it ([guide](guide.md) GD-02, GD-04). The tab, its place after
  REPORT and the vote banner are untouched; no step moves.
- Reviewed against the tour's auto-start (2026-12-08): `App.jsx`'s today's panel starts the guided
  tour by itself only for someone new (a fresh device and an unseen account). The test devices
  are neither; the POLL tab and vote banner are untouched. No step moves.
- Reviewed against "today's panel by default" (2026-12-07): `App.jsx` draws design B only on a device
  that chose it, even with `new_look` on (opt-in until January 30). MP-20's Do and needs now press
  "Try the new look" on both devices first; nothing else moves. The POLL tab and vote banner are
  untouched.
- Reviewed against "Try the new look" (2026-12-07): `App.jsx` mounts the old-look banner in place
  of the "New here?" note. The POLL tab and the poll banner are untouched; no step moves.
- Reviewed against the guided tour (2026-12-07): `App.jsx` and `b/NewLookShell.jsx` mount the
  tour and the "New here?" note, `components/NavTabs.jsx` and `b/TopBar.jsx` only gained a
  `data-tour` mark and the ⋯ entry. The POLL tab and the poll banner are untouched; no step moves.
- Deliberate double voting through the web link from several browsers: one vote per device is documented as not proof against it, and the per-poll-and-address limit (120 a minute, link and guest votes) is proven by unit tests only. So is the refusal of a ballot that names one category twice ("0" and "00").
- A poll that expires while still open: voting stops at its expiry even when a native poll keeps the room longer, and the owner's POLL tab goes back to setup. Unit tests only (`worker/polls.test.js`, `PollTab.test.jsx`): a real run would wait 2 to 24 hours.
- Removing the app drops a native poll's refresh token at once (`app_deauthorized`): unit test only, since uninstalling would take the test device out of its club.
- The 24-hour deletion of the stored refresh token when no meeting.ended arrives, and the +15/+60 minute retries: unit tests (`worker/polls-zoom.test.js`) only.
- Reviewed against #160 (merged with `dev` in 7fe87f8): the new look's top row lost the Pro chip, and
  `NewLookShell.jsx` mounts the three-column footer (Feedback, the Pro slot, Buy me a coffee) under
  every tab. MP-20's one-line Agenda, Timer, Report, Poll row only gains room. MP-01 now says which
  "Upgrade to Pro" it means, since the footer's Pro slot reads the same. No other step moves.
- `openExternalUrl` (2026-12-07): a www.toastmusters.com link now reaches `zoomSdk.openUrl` on the
  apex host (`zoomOpenableUrl`), since Zoom's allow list names only toastmusters.com. Reviewed:
  no step here opens an external link. [new-look](new-look.md) NL-11 and NL-23 prove it, with
  `e2e/zoom.external-links.spec.js`. Not rerun for it.
- Copy link (`fix/zoom-copy-native`): Zoom refuses the app `navigator.clipboard`, so Copy link now
  copies the way Ctrl+C does (`packages/shared/copyText.js`). MP-04 says what it shows. Stood in
  for by `e2e/zoom.copy.spec.js` (the link copied with `navigator.clipboard` refusing, Chromium and
  WebKit); the same helper is run in the real client by [new-look](new-look.md) NL-14. Not rerun.
- New-look banner (`feat/new-look-banner`, 2026-12-07): `NewLookShell.jsx` mounts "The new look is
  in." above the top row, with Learn more (a tour) and Revert to old look; `App.jsx`'s today's panel
  mounts an "Old look:" note only on a device that reverted; `TopBar.jsx` gains a `data-tour`
  attribute. Reviewed: MP-20's top row and "Vote now" under it do not move, and no poll step
  reverts. Panel UI only; [new-look](new-look.md) NL-20, NL-25 and NL-26 and
  `e2e/zoom.new-look.banner.spec.js` cover it. Not rerun.
- Whose poll it is (`fix/poll-owner`, 2026-12-07): in prod the host's device lost its copy of an
  open poll, so A's app showed "Vote now" for A's own poll and the POLL tab went back to setup with
  no Close. `POST /api/polls/current` now answers `mine: true` to the session of the account that
  opened the poll (`worker/polls.test.js`); the banner and the ballot skip such a poll, the POLL tab
  picks the running poll back up from that answer, and Report → Clear keeps a poll still open
  (`packages/shared/__tests__/storage.test.js`). MP-15's Expect says so. Stood in for by
  `e2e/zoom.meeting-polls.spec.js` "the host is never asked to vote in their own poll, and gets it
  back on a device with no copy" (Chromium and WebKit) and `PollTab.test.jsx`. Run in the real client on 2026-12-07 (see
  MP-15), as meeting host and as attendee, with the device's saved copy removed:
  test-runs/2026-12-07-poll-owner-hosts-guests/run.md.
- This meeting's poll choices (`fix/poll-owner`, 2026-12-07): that run found "Post the voting link
  in the meeting chat" ticked again after the app reloaded, so a host who reloads mid-meeting would
  post the link again. The chat post, the Stage option and "Who sees the results" now live in the
  meeting's draft (`toastmaster_poll_draft.options`) until Report → Clear. MP-04's Expect says so.
  Stood in for by `e2e/zoom.meeting-polls.spec.js` "this meeting's choices survive a reload of the
  app" (Chromium and WebKit) and two `PollTab.test.jsx` tests. Not rerun: the chat call and what it
  is given are unchanged; only the stored setting moved.
- Reviewed against #247 (`feat/247-reauth-funnel-events`, 2026-12-20): in `zoomSdk.js`, `promptZoomAuthorize` returns an object that says whether Zoom took the prompt and, if not, why (`sdk_unavailable`, `not_supported`, `prompt_failed` with a plain error code), and the module notes whether `onMyUserContextChange` took its handler. The prompt itself, when it runs and what it is given are unchanged. No call this spec drives changes, so no step moves. [connection-notice](connection-notice.md) CN-02 and CN-05 cover it. Not rerun for it.
- Reviewed against taking speaker names out of analytics (`Shuhao/analytics-remove-speaker-names`, 2026-12-29, #245): the timer and agenda events no longer send
  `speaker_name`, and `timer_started` sends how many speakers were timed instead, counted on the device. Nothing on screen and no
  SDK call changes; no step moves. `speakersTimed.test.js`, `LiveTab.test.jsx`, `TimerContext.test.jsx` and
  `useAgendaEditor.test.jsx` stand in. Not rerun.
- Reviewed against `feat/card-pixels` (#266, 2026-12-22): on Windows and Mac a built-in card goes to Zoom as 640x360 pixels instead of by address in Timer + Camera, with the address as the fallback; phones and tablets keep the address (`zoomSdk.js`, `sendsCardsAsPixels`). Nothing about polls or the chat calls changes, so no step moves. Not rerun.
- Reviewed against #374 (`fix/374-role-picked-at-load`, 2027-01-01): `useLiveTimer.js` sets the default role before the panel
  can be used instead of a moment after it is drawn, so a role picked in that moment stays. The SDK calls that set the card, the
  count-up and the callbacks at load are the same, in the same order. Nothing about polls changes, so no step moves.
  `LiveTab.firstPick.test.jsx` (both looks) stands in. Not rerun.
