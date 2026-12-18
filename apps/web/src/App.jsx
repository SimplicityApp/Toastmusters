import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import SignInFailureNotice from './components/SignInFailureNotice'
import SiteAnnouncement from './components/SiteAnnouncement'
import FlagGate from './components/FlagGate'
import './App.css'

const Landing = lazy(() => import('./pages/Landing'))
const TimerApp = lazy(() => import('./pages/TimerApp'))
const OAuthRedirect = lazy(() => import('./pages/OAuthRedirect'))
const Reconnect = lazy(() => import('./pages/Reconnect'))
const BillingSuccess = lazy(() => import('./pages/BillingSuccess'))
const BillingCancel = lazy(() => import('./pages/BillingCancel'))
const Account = lazy(() => import('./pages/Account'))
const ProActivate = lazy(() => import('./pages/ProActivate'))
const ClubAdmin = lazy(() => import('./pages/ClubAdmin'))
const ClubMagicLink = lazy(() => import('./pages/ClubMagicLink'))

const deferPreload = window.requestIdleCallback || ((cb) => setTimeout(cb, 2000));
deferPreload(() => import('./pages/TimerApp'));

const spinner = (
  <div style={{display:'flex',alignItems:'center',justifyContent:'center',height:'100vh'}}>
    <div style={{width:32,height:32,border:'3px solid #e5e7eb',borderTopColor:'#3b82f6',borderRadius:'50%',animation:'spin 0.6s linear infinite'}} />
    <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
  </div>
);

/**
 * The web timer moved from /app to /timer/app. The Worker 301s /app before the
 * SPA loads; this covers the dev server and any in-app link still on the old
 * path, keeping the query (a Table Topics deep link carries its question there).
 */
function LegacyAppRoute() {
  const { search, hash } = useLocation()
  return <Navigate to={`/timer/app${search}${hash}`} replace />
}

/** A page that does not exist until the `pro` release flag is on. */
const pro = (page) => <FlagGate flag="pro" fallback={spinner}>{page}</FlagGate>;

/**
 * The pages that show the site's announcement above everything (packages/
 * shared/announcements.js, the `web` surface). The web timer shows it too, but
 * inside its panel (TimerApp.jsx): minimized, that window may be shared with
 * the meeting, and the timer fills the screen.
 */
const ANNOUNCEMENT_PAGES = new Set(['/', '/account'])

function PageAnnouncement() {
  const { pathname } = useLocation()
  return ANNOUNCEMENT_PAGES.has(pathname) ? <SiteAnnouncement /> : null
}

function App() {
  return (
    <>
    {/* Above the router: the sign-in link carries whatever page it was clicked
        from as `returnTo`, so a failure can come back to any route. */}
    <SignInFailureNotice />
    <PageAnnouncement />
    <Suspense fallback={spinner}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/timer/app" element={<TimerApp />} />
        {/* Reserved for a timer landing page if / ever becomes a suite home.
            Until then it points at the landing page, which lives at /. */}
        <Route path="/timer" element={<Navigate to="/" replace />} />
        <Route path="/app" element={<LegacyAppRoute />} />
        <Route path="/oauth/redirect" element={<OAuthRedirect />} />
        {/* For users whose Zoom approval lapsed: why Zoom sent them here, and
            "Approve in Zoom". Also a Worker SPA route (worker/index.js). */}
        <Route path="/reconnect" element={<Reconnect />} />
        <Route path="/billing/success" element={<BillingSuccess />} />
        <Route path="/billing/cancel" element={<BillingCancel />} />
        <Route path="/account" element={<Account />} />
        {/* The officer's shareable link. It can only ever land in a browser:
            links open the system browser, never the Zoom sidebar. */}
        <Route path="/pro/:code" element={pro(<ProActivate />)} />
        {/* The officer's console, and the page a mailed admin link lands on.
            Browser-only for the same reason: a magic link cannot open inside
            the Zoom sidebar, and an officer reading their roster is not in a
            meeting. */}
        <Route path="/club/admin" element={pro(<ClubAdmin />)} />
        <Route path="/club/manage" element={pro(<ClubMagicLink />)} />
      </Routes>
    </Suspense>
    </>
  )
}

export default App
