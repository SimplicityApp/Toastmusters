import { lazy, Suspense, useCallback, useState } from 'react';
import ZoomConnectionNotice from '../components/ZoomConnectionNotice';
import ClubStatusBanner from '../components/ClubStatusBanner';
import AnnouncementBanner from '../components/AnnouncementBanner';
import PeriodicPrompts from '../components/PeriodicPrompts';
import TimerSounds from '../components/TimerSounds';
import ContactCapture from '../components/ContactCapture';
import Footer from '../components/Footer';
import TopBar from './TopBar';
import NewLookBanner from './NewLookBanner';
import { PollVoteBanner } from '../components/PollVote';
import { useFlag } from '../hooks/useFlag';
import { markProTourStarted, useProTourAutoStart } from '../hooks/useProTourAutoStart';
import { usePanelRequest } from '../utils/panelRequests';
import { LookContext } from './LookContext';

const TimerTab = lazy(() => import('./TimerTab'));
const AgendaTabB = lazy(() => import('./AgendaTabB'));
const ReportTabB = lazy(() => import('./ReportTabB'));
// The same POLL tab as today's panel: meeting polls (#80) have no design B of their own yet.
const PollTab = lazy(() => import('../components/PollTab'));
const RulesSheet = lazy(() => import('./RulesSheet'));
// Shared with today's panel, and only fetched when someone takes the tour.
const GuideTour = lazy(() => import('../components/GuideTour'));

function TabFallback() {
  return (
    <div className="flex flex-1 items-center justify-center py-16">
      <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-gray-200 border-t-blue-500" />
    </div>
  );
}

/**
 * Design B's panel (plan 13): notices on top, then the Agenda / Timer / Report
 * switch and the ⋯ menu, then the tab, then the same footer as the classic
 * look (#160): Feedback, the Pro slot and Buy me a coffee, always visible.
 * The notices end with the new-look banner, whose "Learn more" runs the
 * guided tour (on the Timer tab, where most of it is); ⋯ → Take the tour runs
 * it again any time.
 */
export default function NewLookShell() {
  const [activeTab, setActiveTab] = useState('live');
  const [showRules, setShowRules] = useState(false);
  // "Clear the timer from my video" from the ⋯ menu. The clear belongs to the
  // Timer tab, which owns the video, so the menu switches there and the tab
  // runs it once for every bump of this counter.
  const [clearRequest, setClearRequest] = useState(0);
  const { enabled: pollsOn } = useFlag('polls');
  // Where the running tour was started from ('banner' or 'menu'), or null.
  const [touring, setTouring] = useState(null);
  // The Pro tour, the same way: 'auto' or 'pro_sheet', or null.
  const [proTouring, setProTouring] = useState(null);
  const [tourTaken, setTourTaken] = useState(false);

  // Stable, so the memoised top bar keeps its menu as it is.
  const startTour = useCallback((source) => {
    setShowRules(false);
    setActiveTab('live');
    setTourTaken(true);
    setProTouring(null);
    setTouring(source);
  }, []);
  const startProTour = useCallback((source) => {
    setShowRules(false);
    setActiveTab('live');
    setTouring(null);
    setProTouring(source);
    // Taken from the Pro sheet or started by itself: either way, never again by itself.
    markProTourStarted();
  }, []);
  // Once, by itself, on a device with Pro; and from the Pro sheet any time.
  // By itself only while the timer's own tab is open: it never takes someone
  // away from the agenda they are typing or the poll they are running.
  useProTourAutoStart(
    useCallback(() => startProTour('auto'), [startProTour]),
    Boolean(touring || proTouring) || activeTab !== 'live'
  );
  // The Pro sheet's "Open" buttons: the tabs, the rules sheet and the Pro tour
  // here; the Sounds and Cards sheets belong to the Timer tab, which opens them.
  usePanelRequest(['agenda', 'poll', 'rules', 'pro-tour'], (part) => {
    if (part === 'pro-tour') startProTour('pro_sheet');
    else if (part === 'rules') setShowRules(true);
    else setActiveTab(part);
  });
  usePanelRequest(['sounds', 'cards'], () => setActiveTab('live'), { take: false });
  const startMenuTour = useCallback(() => startTour('menu'), [startTour]);

  const handleClearVideo = () => {
    setActiveTab('live');
    setClearRequest((count) => count + 1);
  };

  return (
    <LookContext.Provider value="b">
    <div className="app-container flex h-screen w-full flex-col bg-white" data-look="b">
      <ZoomConnectionNotice />
      <ClubStatusBanner />
      <AnnouncementBanner />
      <NewLookBanner onLearnMore={() => startTour('banner')} tourTaken={tourTaken} />
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClearVideo={handleClearVideo}
        onOpenRules={() => setShowRules(true)}
        onStartTour={startMenuTour}
      />
      {/* A poll someone opened in this meeting: one tap to the ballot. */}
      {pollsOn && activeTab !== 'poll' && <PollVoteBanner onOpen={() => setActiveTab('poll')} />}

      <Suspense fallback={<TabFallback />}>
        <div className="flex-1 overflow-y-auto">
          {activeTab === 'live' && (
            <TimerTab
              clearRequest={clearRequest}
              onGoToAgenda={() => setActiveTab('agenda')}
              onOpenRules={() => setShowRules(true)}
            />
          )}
          {activeTab === 'agenda' && <AgendaTabB onSwitchToLive={() => setActiveTab('live')} />}
          {activeTab === 'report' && <ReportTabB onGoToTimer={() => setActiveTab('live')} />}
          {activeTab === 'poll' && pollsOn && <PollTab />}
        </div>
      </Suspense>

      <Footer look="new" />

      {/* Mounted only while open, as the old dialog was, so each open starts
          from the rules as they are now. */}
      {showRules && (
        <Suspense fallback={null}>
          <RulesSheet open={showRules} onClose={() => setShowRules(false)} />
        </Suspense>
      )}
      {touring && (
        <Suspense fallback={null}>
          <GuideTour look="new" source={touring} onClose={() => setTouring(null)} />
        </Suspense>
      )}
      {proTouring && (
        <Suspense fallback={null}>
          <GuideTour look="new" tour="pro" source={proTouring} onClose={() => setProTouring(null)} />
        </Suspense>
      )}
      <PeriodicPrompts />
      <TimerSounds />
      <ContactCapture />
    </div>
    </LookContext.Provider>
  );
}
