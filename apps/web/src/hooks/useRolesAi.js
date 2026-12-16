import { useEntitlement } from './useEntitlement';
import { useFlag } from './useFlag';

/**
 * Whether this user gets the AI roles reader (#241): in Bulk edit roles,
 * "Read with AI" for a text not in the simple format, and uploading a photo
 * or a document.
 *
 * - 'usable': the `roles_ai` flag is on and the plan is Pro.
 * - 'locked': a free plan once `roles_ai` and `pro` are both released. The
 *   controls show with a lock and open the upgrade.
 * - 'hidden': everything else. While either flag is off nobody can get it, so
 *   nothing about it shows; and until both answers are in, a Pro user is not
 *   shown a lock that is about to go away.
 *
 * Bulk edit with the simple format works whatever this says: it is read on
 * the device. The Worker decides for real (worker/roles-import.js); this is
 * only what the dialog offers. Mirrors useAgendaAiAccess and the Zoom app's
 * hook of the same name.
 *
 * @returns {'usable'|'locked'|'hidden'}
 */
export function useRolesAiAccess() {
  const { enabled: released, known: flagsKnown } = useFlag('roles_ai');
  const { enabled: proReleased } = useFlag('pro');
  const { isPro, known: planKnown } = useEntitlement();
  if (!flagsKnown || !planKnown || !released || !proReleased) return 'hidden';
  return isPro ? 'usable' : 'locked';
}
