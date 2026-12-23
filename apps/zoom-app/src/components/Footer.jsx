import { useEffect, useRef, useState, lazy, Suspense, memo } from 'react';
import { Coffee, MessageSquare, Sparkles, Star } from 'lucide-react';
import { useEmailUpdates } from '../hooks/useEmailUpdates';
import { useEntitlement } from '../hooks/useEntitlement';
import { useFlag } from '../hooks/useFlag';
import {
  FEEDBACK_SURVEY_ID,
  PATRON_REDIRECT_URL,
  REVIEW_PROMPT,
  REVIEW_SURVEY_ID,
  ZOOM_MARKETPLACE_REVIEW_URL,
  isProLaunchBadgeDue,
  loadPromptState,
  markPromptAnswered,
  subscribeToPromptState,
} from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import { openExternalUrl } from '../utils/zoomSdk';
import { markEmailSwitchSeen, wasEmailSwitchSeen } from '../utils/emailUpdates';
import { useToast } from '../context/ToastContext';
import { moveFocusWithArrows, usePopover } from '../b/usePopover';
import EmailUpdatesSwitch from './EmailUpdatesSwitch';
import ProComingSoon from './ProComingSoon';
const FeedbackModal = lazy(() => import('./FeedbackModal'));
const EmailUpdatesModal = lazy(() => import('./EmailUpdatesModal'));
// The Pro panel is where a club code is typed, so it opens on the click itself
// rather than a chunk-load later: kept out of the first paint, fetched right
// after it, and rendered directly once it has arrived.
const loadUpgradeModal = () => import('./UpgradeModal');
const LazyUpgradeModal = lazy(loadUpgradeModal);
let LoadedUpgradeModal = null;

// One footer column: an icon above a short label, all three the same width.
const FOOTER_COLUMN =
  'flex min-h-[48px] w-full flex-col items-center justify-center gap-1 rounded-md px-1 py-1.5 text-xs whitespace-nowrap transition-colors duration-150';
const MENU_ITEM =
  'flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm text-gray-900 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none';

// The dot that points at the email switch waits until the app has been of use.
const EMAIL_DOT_AFTER_SPEECHES = 3;

const idle = (fn) => (window.requestIdleCallback || setTimeout)(fn);

// Pairs with a visually hidden "New" in the button, which screen readers get.
function NewDot({ testId }) {
  return (
    <span aria-hidden="true" data-testid={testId} className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-red-500 ring-2 ring-white" />
  );
}

/**
 * The panel's footer, in both looks (#160): three equal columns, left to
 * right, Feedback (a small menu: Send feedback, Rate the app, and the switch for
 * email about new features where the Worker offers it), the Pro slot and Buy me
 * a coffee. The coffee is a thank-you only: it unlocks nothing.
 *
 * @param {{look?: 'classic' | 'new'}} props
 */
export default memo(function Footer({ look = 'classic' }) {
  const { showToast } = useToast();
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showEmailDetails, setShowEmailDetails] = useState(false);
  const email = useEmailUpdates();
  const [emailSeen, setEmailSeen] = useState(wasEmailSwitchSeen);
  const [feedbackMenuOpen, setFeedbackMenuOpen] = useState(false);
  const feedbackButtonRef = useRef(null);
  const feedbackMenuRef = useRef(null);
  usePopover(feedbackMenuOpen, () => setFeedbackMenuOpen(false), [feedbackButtonRef, feedbackMenuRef]);
  // The panel's component is picked when it opens and kept until it closes,
  // so a preload that lands while it is open never swaps it for another
  // component type, which would remount it and lose a typed code.
  const [OpenUpgradeModal, setOpenUpgradeModal] = useState(null);
  const { isPro, known } = useEntitlement();
  const { enabled: proEnabled, known: flagsKnown } = useFlag('pro');
  // Prompt history, for the "New" badge: it goes the moment any Upgrade dialog
  // marks the Pro announcement answered.
  const [promptState, setPromptState] = useState(loadPromptState);
  useEffect(() => subscribeToPromptState(setPromptState), []);
  useEffect(() => {
    loadUpgradeModal()
      .then((module) => {
        LoadedUpgradeModal = module.default;
      })
      .catch(() => {});
  }, []);
  const showNewBadge = !isPro && isProLaunchBadgeDue(promptState);
  const showEmailDot = email.unanswered && !emailSeen && promptState.speechesFinished >= EMAIL_DOT_AFTER_SPEECHES;

  const openFeedbackMenu = () => {
    setFeedbackMenuOpen(true);
    if (email.offered && !emailSeen) {
      markEmailSwitchSeen();
      setEmailSeen(true);
    }
    // Focus the first item once it is drawn, so arrows work straight away.
    setTimeout(() => feedbackMenuRef.current?.querySelector('[role="menuitem"]')?.focus(), 0);
  };

  const chooseFeedbackItem = (action) => () => {
    setFeedbackMenuOpen(false);
    feedbackButtonRef.current?.focus();
    action();
  };

  const handleFeedbackClick = () => {
    idle(() => {
      trackEvent('feedback_button_clicked');
      trackEvent('survey shown', { $survey_id: FEEDBACK_SURVEY_ID });
    });
    setShowFeedbackModal(true);
  };

  // Someone who reviews of their own accord should never see the periodic ask —
  // but only once the listing actually opened, since a client that refused the
  // openUrl capability would otherwise retire the ask for nothing.
  const handleReviewClick = async () => {
    trackEvent('review_prompt_accepted', {
      destination: 'zoom_marketplace',
      source: 'footer',
    });

    if (!(await openExternalUrl(ZOOM_MARKETPLACE_REVIEW_URL))) {
      trackEvent('review_link_failed', { destination: 'zoom_marketplace', source: 'footer' });
      showToast('Could not open the browser. Search "Toastmaster Timer" in the Zoom App Marketplace.', 'error', 6000);
      return;
    }

    if (REVIEW_SURVEY_ID) {
      trackEvent('survey sent', {
        $survey_id: REVIEW_SURVEY_ID,
        $survey_response: 'opened_zoom_marketplace_review',
        $survey_response_0: 'opened_zoom_marketplace_review',
      });
    }
    markPromptAnswered(REVIEW_PROMPT);
  };

  // buymeacoffee.com is not on the Marketplace allow list, so this opens the
  // toastmusters.com redirect to it (worker/index.js, /coffee).
  const handleCoffeeClick = async () => {
    idle(() => trackEvent('cta_clicked', { cta: 'patron', location: 'zoom-footer', look }));
    if (!(await openExternalUrl(PATRON_REDIRECT_URL))) {
      showToast('Could not open the browser. You can buy me a coffee at buymeacoffee.com/shuhao.', 'error', 6000);
    }
  };

  return (
    <>
      {/* Three equal columns, so every label fits in full on one line in a
          360px panel; four inline buttons did not fit 400px. */}
      <footer className="grid w-full grid-cols-3 gap-1 border-t border-gray-200 bg-white px-2 py-1.5">
        <div className="relative">
          <button
            ref={feedbackButtonRef}
            id="feedback-button"
            type="button"
            onClick={() => (feedbackMenuOpen ? setFeedbackMenuOpen(false) : openFeedbackMenu())}
            aria-haspopup="menu"
            aria-expanded={feedbackMenuOpen}
            className={`${FOOTER_COLUMN} text-gray-600 hover:bg-gray-50 hover:text-gray-900 ${feedbackMenuOpen ? 'bg-gray-100' : ''}`}
          >
            <span className="relative flex-shrink-0">
              <MessageSquare className="h-[18px] w-[18px]" aria-hidden="true" />
              {showEmailDot && <NewDot testId="feedback-new-dot" />}
            </span>
            <span>Feedback</span>
            {showEmailDot && <span className="sr-only">{' New'}</span>}
          </button>
          {feedbackMenuOpen && (
            <div
              ref={feedbackMenuRef}
              role="menu"
              aria-label="Feedback"
              onKeyDown={(event) => moveFocusWithArrows(event, feedbackMenuRef.current, '[role^="menuitem"]')}
              className={`absolute bottom-full left-0 z-40 mb-1.5 ${email.offered ? 'w-72' : 'w-48'} overflow-hidden rounded-xl border border-gray-200 bg-white py-1 shadow-[0_12px_28px_rgba(15,23,42,0.22)]`}
            >
              <button type="button" role="menuitem" className={MENU_ITEM} onClick={chooseFeedbackItem(handleFeedbackClick)}>
                <MessageSquare className="h-4 w-4 flex-shrink-0 text-slate-500" aria-hidden="true" />
                Send feedback
              </button>
              <button type="button" role="menuitem" className={MENU_ITEM} onClick={chooseFeedbackItem(handleReviewClick)}>
                <Star className="h-4 w-4 flex-shrink-0 text-slate-500" aria-hidden="true" />
                Rate the app
              </button>
              {email.offered && (
                <EmailUpdatesSwitch
                  on={email.on}
                  saving={email.saving}
                  onChange={(on) => email.answer(on, 'switch')}
                  onLearnMore={chooseFeedbackItem(() => setShowEmailDetails(true))}
                />
              )}
            </div>
          )}
        </div>
        {/* Hidden until the server has said which plan this is, so a Pro user
            never sees "Upgrade" flash before the answer lands — and, the same
            way, until it has said whether Pro billing is released at all. The
            empty cell keeps Buy me a coffee in the right-hand column meanwhile. */}
        {known && flagsKnown && proEnabled ? (
          <button
            type="button"
            onClick={() => setOpenUpgradeModal(() => LoadedUpgradeModal ?? LazyUpgradeModal)}
            data-tour="pro-footer"
            className={`${FOOTER_COLUMN} ${
              isPro ? 'text-amber-600 hover:bg-amber-50' : 'font-medium text-blue-600 hover:bg-blue-50 hover:text-blue-700'
            }`}
            aria-label={isPro ? 'Manage your Pro plan' : 'Upgrade to Pro'}
          >
            {/* A dot, not a "New" pill: a pill would not fit the column. The
                word stays for screen readers. */}
            <span className="relative flex-shrink-0">
              <Sparkles className="h-[18px] w-[18px]" aria-hidden="true" />
              {showNewBadge && <NewDot testId="pro-new-dot" />}
            </span>
            <span>{isPro ? 'Pro' : 'Upgrade to Pro'}</span>
            {showNewBadge && <span className="sr-only">New</span>}
          </button>
        ) : flagsKnown && !proEnabled ? (
          // Before Pro is released: the same place, locked, saying what is
          // coming. Nothing can be bought yet, so there is no upgrade here.
          <ProComingSoon />
        ) : (
          <div />
        )}
        <button
          type="button"
          onClick={handleCoffeeClick}
          className={`${FOOTER_COLUMN} text-gray-600 hover:bg-gray-50 hover:text-gray-900`}
        >
          <Coffee className="h-[18px] w-[18px] flex-shrink-0" aria-hidden="true" />
          <span>Buy me a coffee</span>
        </button>
      </footer>
      {OpenUpgradeModal && (
        <Suspense fallback={null}>
          <OpenUpgradeModal isOpen onClose={() => setOpenUpgradeModal(null)} source="footer" />
        </Suspense>
      )}
      {showEmailDetails && (
        <Suspense fallback={null}>
          <EmailUpdatesModal
            on={email.on}
            saving={email.saving}
            postalAddress={email.postalAddress}
            onAnswer={(on) => {
              setShowEmailDetails(false);
              email.answer(on, 'learn_more');
            }}
            onClose={() => setShowEmailDetails(false)}
          />
        </Suspense>
      )}
      {showFeedbackModal && (
        <Suspense fallback={null}>
          <FeedbackModal
            isOpen={showFeedbackModal}
            onClose={() => setShowFeedbackModal(false)}
          />
        </Suspense>
      )}
    </>
  );
});
