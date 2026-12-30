import { memo } from 'react';
import { Lock } from 'lucide-react';
import { trackEvent } from '../utils/posthog';
import { POLLS_LOCK_MESSAGES, usePollsAccess } from '../hooks/usePollsAccess';
import MoreMenu from './MoreMenu';

// Agenda, Timer, Report: the meeting's own order. The ids stay what NavTabs
// sends to PostHog ('live' for the timer), so tab_viewed compares across looks.
export const TABS = Object.freeze([
  { id: 'agenda', label: 'Agenda', tour: 'agenda-tab' },
  { id: 'live', label: 'Timer' },
  { id: 'report', label: 'Report' },
]);

/** Last, as in today's panel: the vote is taken at the end of the meeting. Always there, locked until polls and Pro are this user's. */
const POLL_TAB = Object.freeze({ id: 'poll', label: 'Poll', tour: 'poll-tab' });

/**
 * Design B's top row (the BTop board): the Agenda / Timer / Report switch and
 * the ⋯ menu, on one line at 360px. The switch takes whatever the menu leaves,
 * so nothing wraps. Pro lives in the footer's middle column (#160).
 *
 * @param {{
 *   activeTab: string,
 *   onTabChange: (id: string) => void,
 *   onClearVideo: () => void,
 *   onOpenRules: () => void,
 *   onStartTour?: () => void,
 * }} props
 */
export default memo(function TopBar({ activeTab, onTabChange, onClearVideo, onOpenRules, onStartTour }) {
  const tabs = [...TABS, POLL_TAB];
  // Locked the way Sounds is: greyed, with a small lock, and still opens, so a
  // free user can see what is behind it (the setup inside is locked).
  const { lockReason: pollLockReason } = usePollsAccess();
  const select = (id) => {
    if (id === activeTab) return;
    (window.requestIdleCallback || setTimeout)(() =>
      trackEvent('tab_viewed', { tab_name: id, previous_tab: activeTab, look: 'b' })
    );
    onTabChange(id);
  };

  return (
    <div className="flex items-center gap-1 px-3 py-2">
      <nav aria-label="Sections" data-tour="tabs" className="flex min-w-0 flex-1 gap-0.5 rounded-[9px] bg-slate-100 p-[3px]">
        {tabs.map((tab) => {
          const active = tab.id === activeTab;
          const locked = tab.id === 'poll' && Boolean(pollLockReason);
          return (
            <button
              key={tab.id}
              type="button"
              data-ph-capture-attribute-control={`tab-${tab.id}`}
              data-tour={tab.tour}
              data-locked={locked ? 'true' : undefined}
              data-tooltip={locked ? POLLS_LOCK_MESSAGES[pollLockReason] : undefined}
              onClick={() => select(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex min-w-0 flex-1 items-center justify-center gap-0.5 rounded-[7px] py-1.5 text-center text-[13px] transition-colors ${
                active
                  ? 'bg-white font-semibold text-gray-900 shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                  : locked
                    ? 'text-slate-400 hover:text-slate-500'
                    : 'text-slate-600 hover:text-gray-900'
              }`}
            >
              <span className="truncate">{tab.label}</span>
              {locked && <Lock className="h-3 w-3 flex-shrink-0 text-slate-500" aria-hidden="true" data-testid="poll-tab-lock" />}
            </button>
          );
        })}
      </nav>
      <MoreMenu onClearVideo={onClearVideo} onOpenRules={onOpenRules} onStartTour={onStartTour} />
    </div>
  );
});
