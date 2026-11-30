import { useEntitlement } from './useEntitlement';
import { useFlag } from './useFlag';

/**
 * Whether this user gets the AI agenda reader (#111): "Read with AI" for a
 * paste no format matches, and uploading a photo or a document.
 *
 * - 'usable': the `agenda_ai` flag is on and the plan is Pro.
 * - 'locked': a free plan once `agenda_ai` and `pro` are both released. The
 *   controls show with a lock and open the upgrade.
 * - 'hidden': everything else. While either flag is off nobody can get it, so
 *   nothing about it shows; and until both answers are in, a Pro user is not
 *   shown a lock that is about to go away.
 *
 * The Worker decides for real (worker/agenda-import.js); this is only what the
 * dialog offers. Mirrors the Zoom app's hook of the same name.
 *
 * @returns {'usable'|'locked'|'hidden'}
 */
export function useAgendaAiAccess() {
  const { enabled: released, known: flagsKnown } = useFlag('agenda_ai');
  const { enabled: proReleased } = useFlag('pro');
  const { isPro, known: planKnown } = useEntitlement();
  if (!flagsKnown || !planKnown || !released || !proReleased) return 'hidden';
  return isPro ? 'usable' : 'locked';
}
