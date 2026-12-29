import { contactKey } from './contact.js';
import { moveKey } from './settings-move.js';
import { optInKey } from './email-updates.js';
import { mailLogKey, optOutKey } from './unsubscribe.js';

/**
 * Removing everything we hold for one Zoom user.
 *
 * Called when a user uninstalls the app and Zoom tells us not to retain their
 * data. The synced settings, the copy of their settings kept for the move to
 * the new address (worker/settings-move.js) and the card artwork are theirs,
 * and the Zoom account email and name (worker/contact.js) came from Zoom,
 * which requires deleting it after deauthorization; all four go. So do the
 * yes to email updates (worker/email-updates.js), the email opt-out and the log
 * of which announcements were sent to the user (worker/unsubscribe.js): they
 * describe that same contact and go with it, so a user who adds the app again
 * is a new contact, on for email by default again (docs/EMAIL_ANNOUNCEMENTS.md). The Stripe customer link and any subscription
 * record are ours (billing history we are obliged to keep), so those stay.
 *
 * Every step is best-effort and independent: a failed R2 delete must not stop
 * the KV deletes, and vice versa.
 *
 * @param {Object} env - PROFILES, CARD_ASSETS
 * @param {string} uid
 * @returns {Promise<{profileDeleted: boolean, assetsDeleted: number, contactDeleted: boolean, moveDeleted: boolean, mailingDeleted: boolean}>}
 */
export async function purgeUserData(env, uid) {
  const result = { profileDeleted: false, assetsDeleted: 0, contactDeleted: false, moveDeleted: false, mailingDeleted: false };
  if (!uid) return result;

  if (env.PROFILES) {
    try {
      await env.PROFILES.delete(`profile:zoom:${uid}`);
      result.profileDeleted = true;
    } catch (error) {
      console.error('Failed to delete profile for', uid, error?.message || error);
    }
  }

  if (env.CARD_ASSETS) {
    try {
      let cursor;
      do {
        const listed = await env.CARD_ASSETS.list({ prefix: `card/${uid}/`, cursor });
        const keys = listed.objects.map((o) => o.key);
        if (keys.length) {
          await env.CARD_ASSETS.delete(keys);
          result.assetsDeleted += keys.length;
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    } catch (error) {
      console.error('Failed to delete card assets for', uid, error?.message || error);
    }
  }

  if (env.PROFILES) {
    try {
      await env.PROFILES.delete(contactKey(uid));
      result.contactDeleted = true;
    } catch (error) {
      console.error('Failed to delete contact for', uid, error?.message || error);
    }

    try {
      await env.PROFILES.delete(moveKey(uid));
      result.moveDeleted = true;
    } catch (error) {
      console.error('Failed to delete the settings-move copy for', uid, error?.message || error);
    }

    // Three keys, each tried whatever happens to the others.
    const mailing = await Promise.allSettled([
      env.PROFILES.delete(optInKey(uid)),
      env.PROFILES.delete(optOutKey(uid)),
      env.PROFILES.delete(mailLogKey(uid)),
    ]);
    const failed = mailing.find((outcome) => outcome.status === 'rejected');
    if (failed) {
      console.error('Failed to delete the email answer, opt-out or send log for', uid, failed.reason?.message || failed.reason);
    } else {
      result.mailingDeleted = true;
    }
  }

  return result;
}
