import { lazy, Suspense, useState } from 'react';
import ZoomConnectionNotice from '../components/ZoomConnectionNotice';
import ClubStatusBanner from '../components/ClubStatusBanner';
import AnnouncementBanner from '../components/AnnouncementBanner';
import PeriodicPrompts from '../components/PeriodicPrompts';
import TimerSounds from '../components/TimerSounds';
import ContactCapture from '../components/ContactCapture';
import Footer from '../components/Footer';
import TopBar from './TopBar';
import NewLookBanner from './NewLookBanner';
import NewLookTour from './NewLookTour';
import { PollVoteBanner } from '../components/PollVote';
import { useFlag } from '../hooks/useFlag';
import { LookContext } from './LookContext';

const TimerTab = lazy(() => import('./TimerTab'));
const AgendaTabB = lazy(() => import('./AgendaTabB'));
const ReportTabB = lazy(() => import('./ReportTabB'));
// The same POLL tab as today's panel: meeting polls (#80) have no design B of their own yet.
const PollTab = lazy(() => import('../components/PollTab'));
const RulesSheet = lazy(() => import('./RulesSheet'));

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
 * The notices end with the new-look banner, whose "Learn more" runs the tour
 * of what moved (on the Timer tab, where most of it is).
 */
export default function NewLookShell() {
  const [activeTab, setActiveTab] = useState('live');
  const [showRules, setShowRules] = useState(false);
  // "Clear the timer from my video" from the ⋯ menu. The clear belongs to the
  // Timer tab, which owns the video, so the menu switches there and the tab
  // runs it once for every bump of this counter.
  const [clearRequest, setClearRequest] = useState(0);
  const { enabled: pollsOn } = useFlag('polls');
  const [touring, setTouring] = useState(false);
  const [tourTaken, setTourTaken] = useState(false);

  const startTour = () => {
    setShowRules(false);
    setActiveTab('live');
    setTourTaken(true);
    setTouring(true);
  };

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
      <NewLookBanner onLearnMore={startTour} tourTaken={tourTaken} />
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClearVideo={handleClearVideo}
        onOpenRules={() => setShowRules(true)}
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
      {touring && <NewLookTour onClose={() => setTouring(false)} />}
      <PeriodicPrompts />
      <TimerSounds />
      <ContactCapture />
    </div>
    </LookContext.Provider>
  );
}
