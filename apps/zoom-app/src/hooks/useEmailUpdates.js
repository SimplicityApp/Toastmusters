import { useSyncExternalStore } from 'react';
import { getEmailUpdates, subscribeEmailUpdates } from '../utils/emailUpdates';

/** Where this account stands on email updates, live (utils/emailUpdates.js); null offers nothing. */
export function useEmailUpdates() {
  return useSyncExternalStore(subscribeEmailUpdates, getEmailUpdates, getEmailUpdates);
}
