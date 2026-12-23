import { useLocation } from 'react-router-dom'
import { useFlag } from '../hooks/useFlag'
import { useWebIdentity } from '../hooks/useEntitlement'
import NotFoundView from './NotFoundView'
import SignInToOpenView from './SignInToOpenView'

/**
 * A whole page behind a release flag (worker/flags.js), wrapped at the route.
 *
 * Until the flags have landed it shows `fallback`. While the flag is off, a
 * signed-out visitor is asked to sign in (SignInToOpenView): the flag was
 * asked about them as anonymous, and a rollout to their account only shows
 * once they have signed in. A signed-in visitor the flag is off for gets the
 * not-found view. Either way the page itself is never mounted, so nothing in
 * it (activating a code, spending a mailed token, loading a roster) can run
 * against a feature that is not released.
 */
export default function FlagGate({ flag, fallback = null, children }) {
  const { enabled, known } = useFlag(flag)
  const identity = useWebIdentity()
  const { pathname, search } = useLocation()
  if (!known) return fallback
  if (enabled) return children
  // The flags and the identity come from the same /api/me answer, but each
  // hook hears it on its own tick: wait for both rather than flash a view.
  if (identity === null) return fallback
  if (!identity.identified) return <SignInToOpenView returnTo={`${pathname}${search}`} />
  return <NotFoundView />
}
