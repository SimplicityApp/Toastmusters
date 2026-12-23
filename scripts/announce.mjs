#!/usr/bin/env node
/**
 * Send one announcement email to every stored Zoom contact who said yes to
 * email updates and has not opted out. Run by hand; a dry run unless --send is
 * given.
 *
 *   node scripts/announce.mjs --env production --campaign scripts/announcements/2027-01-pro-launch.json
 *   node scripts/announce.mjs --env production --campaign <file> --send --only <your uid or address>
 *   node scripts/announce.mjs --env production --campaign <file> --send [--limit 100]
 *   node scripts/announce.mjs --env production --campaign <file> --send --at 2027-01-05T14:00Z
 *   node scripts/announce.mjs --env production --campaign <file> --cancel-scheduled
 *
 * --at hands the messages to Resend now for delivery at that time (up to 30
 * days ahead); --cancel-scheduled cancels the ones not yet delivered and takes
 * them out of the log, so the campaign can be scheduled again.
 *
 * Reads PROFILES through wrangler (contacts, opt-ins, opt-outs, the send log), sends
 * through Resend in batches of up to 100, and logs each accepted message under
 * maillog:zoom:<uid>. A rerun skips everyone the log already has for this
 * campaign, so a send stopped by a daily quota picks up where it stopped.
 *
 * Environment:
 *   RESEND_API_KEY            a sending key for the Resend account (live send)
 *   UNSUBSCRIBE_SIGNING_KEY   the Worker secret of the same name, for the env
 *   ANNOUNCE_POSTAL_ADDRESS   the sender's mailing address (CASL, live send)
 *   (on a Mac the two keys can live in the Keychain instead: scripts/lib/keychain.mjs)
 *   POSTHOG_API_KEY           the public PostHog project key (phc_…), optional:
 *                             counts each send and cancel in PostHog, no addresses
 *
 * The whole procedure, and where opt-outs live: docs/EMAIL_ANNOUNCEMENTS.md.
 */

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIN_DAYS_SINCE_LAST, MAX_BATCH, campaignProblems, cancelScheduled, loadAudience, parseScheduleTime, scheduledSends, sendAnnouncement, sendProblems,
} from './lib/announce.mjs';
import { checkUnsubscribeLink, maskEmail, recordCancels, recordSends, renderAll, sampleMessage, stoppedAdvice, survey } from './lib/announce-actions.mjs';
import { keysFor } from './lib/keychain.mjs';
import { posthogKeyFromEnv, posthogRecorder } from './lib/posthog-events.mjs';
import { resendSender } from './lib/resend.mjs';
import { rootOrigin, wranglerKv } from './lib/wrangler-kv.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument: ${argv[i]}`);
    const name = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return flags;
}

const USAGE = `Usage: node scripts/announce.mjs --env production|dev --campaign <file.json> [--send] [--at <time>] [--only <uid|address>] [--limit <n>] [--yes]
       node scripts/announce.mjs --env production|dev --campaign <file.json> --cancel-scheduled [--yes]
Without --send it is a dry run: counts, one sample message, nothing sent or written.
--at schedules delivery: an ISO time with its zone, such as 2027-01-05T14:00Z or 2027-01-05T09:00-05:00, 10 minutes to 30 days ahead.
--cancel-scheduled cancels this campaign's scheduled emails that have not gone out yet.`;

// When a scheduled time is, in UTC and in this machine's zone.
const describeTime = (iso) => `${iso} (${new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })} here)`;

async function confirm(question, expected) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim() === expected;
  } finally {
    rl.close();
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(USAGE);
    return;
  }
  // A value flag given without its value must never widen a send: a bare
  // `--only` would otherwise read as "everyone".
  const missing = ['env', 'campaign', 'only', 'limit', 'at'].filter((name) => name in flags && (typeof flags[name] !== 'string' || !flags[name].trim()));
  const unknown = Object.keys(flags).filter((name) => !['env', 'campaign', 'only', 'limit', 'at', 'send', 'yes', 'cancel-scheduled', 'help'].includes(name));
  if (missing.length || unknown.length || !flags.campaign || (flags.env !== 'production' && flags.env !== 'dev')) {
    if (missing.length) console.error(`Needs a value: ${missing.map((n) => `--${n}`).join(', ')}`);
    if (unknown.length) console.error(`Unknown option: ${unknown.map((n) => `--${n}`).join(', ')}`);
    console.log(USAGE);
    process.exit(2);
  }
  if (['send', 'yes', 'cancel-scheduled'].some((name) => flags[name] !== undefined && flags[name] !== true)) {
    console.error('--send, --yes and --cancel-scheduled take no value.');
    process.exit(2);
  }
  const cancelling = flags['cancel-scheduled'] === true;
  if (cancelling && ['send', 'at', 'only', 'limit'].some((name) => name in flags)) {
    console.error('--cancel-scheduled goes with --env, --campaign and --yes only.');
    process.exit(2);
  }
  let scheduledAt;
  if (typeof flags.at === 'string') {
    const parsed = parseScheduleTime(flags.at);
    if (parsed.problem) {
      console.error(parsed.problem);
      process.exit(2);
    }
    scheduledAt = parsed.iso;
  }
  const env = flags.env;
  const live = flags.send === true;
  const limit = flags.limit === undefined ? Infinity : Number(flags.limit);
  if (!(limit > 0)) throw new Error('--limit must be a positive number');
  const only = typeof flags.only === 'string' ? flags.only : undefined;

  const campaign = JSON.parse(readFileSync(resolve(flags.campaign), 'utf8'));
  const problems = campaignProblems(campaign);
  if (problems.length && !cancelling) {
    console.error(`The campaign file has problems:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }

  const origin = rootOrigin(env, join(repoRoot, 'wrangler.jsonc'));
  // The keys: the environment variable, else the macOS Keychain (scripts/lib/keychain.mjs).
  const keys = keysFor(env);
  const settings = {
    postalAddress: process.env.ANNOUNCE_POSTAL_ADDRESS ?? '',
    signingKey: keys.signingKey,
    apiKey: keys.apiKey,
  };

  const mode = cancelling ? 'CANCEL SCHEDULED' : live ? (scheduledAt ? 'LIVE SCHEDULE' : 'LIVE SEND') : 'dry run, nothing is sent or written';
  console.log(`Campaign ${campaign.id} on ${env} (${origin}) — ${mode}`);
  if (scheduledAt) console.log(`Delivery at:                  ${describeTime(scheduledAt)}`);
  const store = wranglerKv({ env });
  const recorder = posthogRecorder({ apiKey: posthogKeyFromEnv(), host: new URL(origin).host, environment: env });

  if (cancelling) {
    // Not through survey: calling a send back must work without its segment's list.
    const audience = await loadAudience(store);
    const scheduled = scheduledSends(audience.mailLogs, campaign.id);
    console.log(`Scheduled, not yet delivered: ${scheduled.pending.length}`);
    console.log(`Scheduled, time already past: ${scheduled.past} (gone out; these can't be cancelled)`);
    if (!scheduled.pending.length) {
      console.log('Nothing to cancel.');
      return;
    }
    const times = [...new Set(scheduled.pending.map((p) => p.scheduledFor))];
    for (const time of times) console.log(`  due ${describeTime(time)}`);
    if (!settings.apiKey) {
      console.log('Cannot cancel:\n- RESEND_API_KEY is not set.');
      process.exit(1);
    }
    if (!flags.yes) {
      const n = scheduled.pending.length;
      const ok = await confirm(`Cancel ${n} scheduled email(s)? Type ${n} to confirm: `, String(n));
      if (!ok) {
        console.log('Not confirmed; nothing cancelled.');
        process.exit(1);
      }
    }
    const result = await cancelScheduled({
      campaignId: campaign.id,
      pending: scheduled.pending,
      provider: resendSender({ apiKey: settings.apiKey }),
      store,
      mailLogs: audience.mailLogs,
      print: (line) => console.log(line),
    });
    await recordCancels(recorder, { campaign, uids: result.cancelledUids, print: (line) => console.log(line) });
    console.log(`\nCancelled ${result.cancelled}; they are out of the log, so the campaign can be scheduled or sent to them again.`);
    if (result.failed.length) console.log(`${result.failed.length} could not be cancelled (listed above) and stay logged; check them in the Resend dashboard.`);
    if (result.logFailure) {
      console.log(`Cancelled in Resend, but the log could not be updated, so a send would still skip: ${result.logFailure.uids.join(' ')} (${result.logFailure.message}).`);
    }
    if (result.failed.length || result.logFailure) process.exit(1);
    return;
  }
  const { audience, counts, thisRun, batches, scheduled } = await survey(store, campaign, { only, limit });
  console.log(`Contacts stored:              ${counts.contacts}`);
  console.log(`  no usable email:            ${counts.noEmail}`);
  if (counts.badId) console.log(`  uid a link can't be signed for: ${counts.badId}`);
  console.log(`  opted out:                  ${counts.optedOut}`);
  console.log(`  already sent this campaign: ${counts.alreadySent}`);
  if (scheduled.pending.length) console.log(`    of them scheduled, not yet delivered: ${scheduled.pending.length}`);
  console.log(`  haven't said yes to email:  ${counts.noOptIn}`);
  if (campaign.segment) console.log(`  not in the segment "${campaign.segment}": ${counts.notInSegment}`);
  if (counts.tooSoon) console.log(`  had another campaign in the last ${campaign.minDaysSinceLast ?? DEFAULT_MIN_DAYS_SINCE_LAST} days: ${counts.tooSoon}`);
  console.log(`  same address as another:    ${counts.duplicate}`);
  if (only) console.log(`  left out by --only:         ${counts.notSelected}`);
  console.log(`Recipients:                   ${counts.recipients}`);
  console.log(`This run:                     ${thisRun.length} in ${batches} batch(es) of up to ${MAX_BATCH}`);
  if (only) for (const r of thisRun) console.log(`  ${r.uid}  ${maskEmail(r.email)}`);

  // The sample: a made-up recipient, so a dry run never prints a real person.
  const message = sampleMessage(campaign, { origin, ...settings });
  const htmlFile = join(mkdtempSync(join(tmpdir(), 'announce-')), `${campaign.id}-sample.html`);
  writeFileSync(htmlFile, message.html);
  console.log(`\n--- sample message ---`);
  console.log(`From: ${message.from}`);
  if (message.replyTo) console.log(`Reply-To: ${message.replyTo}`);
  console.log(`To: ${message.to}`);
  console.log(`Subject: ${message.subject}`);
  for (const [name, value] of Object.entries(message.headers)) console.log(`${name}: ${value}`);
  console.log(`\n${message.text}`);
  console.log(`--- end of sample (HTML part: ${htmlFile}) ---\n`);

  const blockers = sendProblems(campaign, settings);
  if (settings.signingKey) {
    const check = await checkUnsubscribeLink(origin, settings.signingKey);
    console.log(`Unsubscribe link check: ${check.ok ? 'the deployed Worker accepts this key' : check.message}`);
    if (!check.ok) blockers.push(`Unsubscribe links would not work: ${check.message}.`);
  }
  console.log(
    recorder.enabled
      ? 'PostHog: each email sent is counted as announcement_email_sent (no addresses).'
      : 'PostHog: POSTHOG_API_KEY is not set, so this send would not be counted in PostHog.'
  );
  if (blockers.length) console.log(`${live ? 'Cannot send' : 'A live send would refuse'}:\n- ${blockers.join('\n- ')}`);
  if (!live) return;
  if (blockers.length) process.exit(1);
  if (!thisRun.length) {
    console.log('Nobody to send to.');
    return;
  }

  const messages = renderAll(campaign, thisRun, { origin, ...settings });

  if (!flags.yes) {
    const verb = scheduledAt ? `Schedule for ${scheduledAt}` : 'Send';
    const ok = await confirm(`${verb} to ${thisRun.length} ${env} contact(s)? Type ${thisRun.length} to confirm: `, String(thisRun.length));
    if (!ok) {
      console.log('Not confirmed; nothing sent.');
      process.exit(1);
    }
  }

  const summary = await sendAnnouncement({
    recipients: thisRun,
    campaign,
    provider: resendSender({ apiKey: settings.apiKey }),
    store,
    mailLogs: audience.mailLogs,
    scheduledAt,
    render: (recipient) => messages.get(recipient.uid),
    onBatch: recordSends(recorder, { campaign, scheduledAt, test: Boolean(only), print: (line) => console.log(line) }),
    print: (line) => console.log(line),
  });

  const done = scheduledAt ? `Scheduled ${summary.sent} for ${describeTime(scheduledAt)}` : `Sent ${summary.sent}`;
  console.log(`\n${done} in ${summary.batches} batch(es); logged under maillog:zoom:<uid>.`);
  if (scheduledAt) console.log('To call them back before then: the same command with --cancel-scheduled instead of --send and --at.');
  if (summary.optedOutDuringRun) console.log(`${summary.optedOutDuringRun} opted out while this ran and were skipped.`);
  if (summary.stopped) {
    console.log(`Stopped: ${summary.stopped.name}: ${summary.stopped.message}\n${stoppedAdvice(summary)}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
