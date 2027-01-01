import { useSyncExternalStore } from 'react';
import { loadTimeInputMode, subscribeTimeInputMode } from '@toastmaster-timer/shared';

/** How times are typed, 'minsec' or 'seconds', live. saveTimeInputMode changes it everywhere. */
export function useTimeInputMode() {
  return useSyncExternalStore(subscribeTimeInputMode, loadTimeInputMode, loadTimeInputMode);
}
