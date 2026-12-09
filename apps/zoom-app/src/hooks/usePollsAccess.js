import { useEntitlement } from './useEntitlement';
import { useFlag } from './useFlag';

/** Why running a poll is locked, as the POLL tab says it. */
export const POLLS_LOCK_MESSAGES = Object.freeze({
  pro: 'Running a poll is a Pro feature. Voting is free: anyone in the meeting can vote in a poll someone else opens.',
  unreleased: 'Hold tight! Polls are coming soon.',
});

/**
 * Whether this user may run a poll: the `polls` release flag and Pro both,
 * as the Worker checks before it opens one. The POLL tab always shows, so
 * everyone can see what is on the way, the way Sounds does; anyone who cannot
 * run a poll gets the setup locked, with lockReason saying why: 'pro' once
 * polls and Pro are both released, 'unreleased' before. While the answers are
 * not in yet it is unusable but not locked, so a Pro user never sees a lock
 * flash on load.
 *
 * @returns {{usable: boolean, lockReason: 'pro'|'unreleased'|null}}
 */
export function usePollsAccess() {
  const { enabled: pollsReleased, known: flagsKnown } = useFlag('polls');
  const { enabled: proReleased } = useFlag('pro');
  const { isPro, known: entitlementKnown } = useEntitlement();
  const usable = flagsKnown && pollsReleased && isPro;
  let lockReason = null;
  if (flagsKnown && entitlementKnown && !usable) {
    lockReason = pollsReleased && proReleased ? 'pro' : 'unreleased';
  }
  return { usable, lockReason };
}
