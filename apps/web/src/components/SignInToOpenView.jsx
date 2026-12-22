import React from 'react'
import { Link } from 'react-router-dom'
import { trackEvent } from '../utils/posthog'
import { signInUrl } from '../utils/webIdentity'

/**
 * What a page behind a release flag shows a signed-out visitor while the flag
 * is off for them (FlagGate).
 *
 * The flag may be on for their account and off only for "nobody in
 * particular": a rollout targets accounts, so a browser that has not signed in
 * is asked about as anonymous. Before this, such a visitor got "Page not
 * found" with no way forward (launch day, 2026-12-20: "Manage your club" from
 * the Zoom app). Signing in comes back to the same address, where the flag is
 * asked again for their account; if it is still off for them, FlagGate shows
 * the not-found view then.
 *
 * Like NotFoundView it never mentions a flag.
 *
 * @param {Object} props
 * @param {string} props.returnTo - the page to come back to, path and query
 */
export default function SignInToOpenView({ returnTo }) {
  return (
    <div className="min-h-screen bg-gray-900 text-white">
      <header className="border-b border-white/10 bg-black/25 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-4">
          <Link to="/" className="flex items-center gap-3 text-white no-underline">
            <img src="/Toastmasters-Timer-logo.jpg" alt="Toastmusters Timer" className="h-10 w-10 rounded-xl object-cover shadow-sm ring-1 ring-white/20" />
            <h1 className="text-xl font-semibold">Toastmusters Timer</h1>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-12">
        <section className="rounded-2xl border border-white/10 bg-black/30 px-6 py-8" data-testid="sign-in-to-open">
          <h2 className="text-2xl font-bold">Sign in to open this page</h2>
          <p className="mt-3 text-gray-300">
            Sign in with the Zoom account you use for the timer. No password: Zoom confirms who you are.
          </p>
          <a
            href={signInUrl(returnTo)}
            onClick={() => trackEvent('signin_to_open_clicked', { path: returnTo.split('?')[0] })}
            className="mt-6 inline-flex rounded-lg bg-white px-4 py-2 font-semibold text-gray-900 no-underline hover:bg-gray-100"
            data-testid="sign-in-with-zoom"
          >
            Sign in with Zoom
          </a>
          <Link to="/timer/app" className="mt-4 block text-sm text-gray-400 underline hover:text-gray-200">
            Open the timer instead
          </Link>
        </section>
      </main>
    </div>
  )
}
