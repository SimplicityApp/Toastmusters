import { useCallback, useState, lazy, Suspense } from 'react';
import { TimerProvider } from './context/TimerContext';
import { ToastProvider } from './context/ToastContext';
import NavTabs from './components/NavTabs';
import Footer from './components/Footer';
import PeriodicPrompts from './components/PeriodicPrompts';
import TimerSounds from './components/TimerSounds';
import ContactCapture from './components/ContactCapture';
import ZoomConnectionNotice from './components/ZoomConnectionNotice';
import ClubStatusBanner from './components/ClubStatusBanner';
import AnnouncementBanner from './components/AnnouncementBanner';
import OldLookNote from './components/OldLookNote';
import OldLookBanner from './components/OldLookBanner';
import { useNewLook } from './hooks/useNewLook';
import { useGuideAutoStart } from './hooks/useGuideAutoStart';
import { PollVoteBanner } from './components/PollVote';
import { useFlag } from './hooks/useFlag';
import './App.css';

const LiveTab = lazy(() => import('./components/LiveTab'));
const AgendaTab = lazy(() => import('./components/AgendaTab'));
const ReportTab = lazy(() => import('./components/ReportTab'));
// Design B. Its own chunk, so today's panel does not ship the new one's code.
const NewLookShell = lazy(() => import('./b/NewLookShell'));
const PollTab = lazy(() => import('./components/PollTab'));
// The guided tour, shared with design B; only fetched when someone takes it.
const GuideTour = lazy(() => import('./components/GuideTour'));

/**
 * The panel shipped today: tabs, the Live tab, the footer. The guided tour
 * starts from the old-look banner (or its "New here?" note) or the Live tab's
 * display menu, on the Live tab, where everything it shows is; and by itself,
 * once, for someone new (hooks/useGuideAutoStart.js).
 */
export function ClassicShell() {
  const [activeTab, setActiveTab] = useState('live');
  const { enabled: pollsOn } = useFlag('polls');
  // Where the running tour was started from ('banner', 'welcome' or 'menu'), or null.
  const [touring, setTouring] = useState(null);
  const [tourTaken, setTourTaken] = useState(false);
  // Stable, so the memoised Live tab is not drawn again for it.
  const startTour = useCallback((source) => {
    setActiveTab('live');
    setTourTaken(true);
    setTouring(source);
  }, []);
  const startMenuTour = useCallback(() => startTour('menu'), [startTour]);
  // Someone new (a fresh device and an account the Worker has never seen):
  // the tour starts by itself, once.
  const [autoToured, setAutoToured] = useState(false);
  useGuideAutoStart(
    useCallback(() => {
      setAutoToured(true);
      startTour('auto');
    }, [startTour])
  );

  return (
    <div className="app-container w-full h-screen flex flex-col bg-white">
      <ZoomConnectionNotice />
      {/* Above the tabs, ahead of everything: the week of warning a club
          gets before it loses Pro has to be seen by whoever is timing, who
          is rarely whoever pays. */}
      <ClubStatusBanner />
      <AnnouncementBanner />
      {/* After "Revert to old look": the way back to design B. */}
      <OldLookNote />
      {/* "Try the new look" and the tour while `new_look` is on; else, for
          someone new, the tour once. */}
      <OldLookBanner onStartTour={startTour} tourTaken={tourTaken} hideWelcome={autoToured} />
      <NavTabs activeTab={activeTab} onTabChange={setActiveTab} />
      {/* A poll someone opened in this meeting: one tap to the ballot. Design B
          mounts the same banner and tab (b/NewLookShell.jsx). Only while
          `polls` is out for this account: the banner asks the Worker every
          15 s, and until polls are out nobody can open one. */}
      {pollsOn && activeTab !== 'poll' && <PollVoteBanner onOpen={() => setActiveTab('poll')} />}

      <Suspense fallback={
        <div style={{display:'flex',alignItems:'center',justifyContent:'center',height:'100%',flex:1}}>
          <div style={{width:32,height:32,border:'3px solid #e5e7eb',borderTopColor:'#3b82f6',borderRadius:'50%',animation:'spin 0.6s linear infinite'}} />
          <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
        </div>
      }>
        <div className="flex-1 overflow-y-auto">
          {activeTab === 'live' && <LiveTab onStartTour={startMenuTour} />}
          {activeTab === 'agenda' && <AgendaTab onSwitchToLive={() => setActiveTab('live')} />}
          {activeTab === 'report' && <ReportTab />}
          {activeTab === 'poll' && <PollTab />}
        </div>
      </Suspense>

      <Footer />
      {touring && (
        <Suspense fallback={null}>
          <GuideTour look="classic" source={touring} onClose={() => setTouring(null)} />
        </Suspense>
      )}
      <PeriodicPrompts />
      <TimerSounds />
      <ContactCapture />
    </div>
  );
}

function App() {
  // Today's panel for everyone until design B becomes everyone's panel; while
  // `new_look` is on, a device may choose design B ("Try the new look").
  const newLook = useNewLook();

  return (
    <ToastProvider>
      <TimerProvider>
        {newLook ? (
          <Suspense fallback={null}>
            <NewLookShell />
          </Suspense>
        ) : (
          <ClassicShell />
        )}
      </TimerProvider>
    </ToastProvider>
  );
}

export default App;
