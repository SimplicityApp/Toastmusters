import { useState, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { useTimer, useTimerTick } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { DEFAULT_ROLE_RULES, DEFAULT_CUSTOM_RULES, BREAK_ROLE, DEFAULT_BREAK_SECONDS, deriveBreakRules, timingFor, timesInOrder, getDisplaySeconds, initCardImages, subscribeCardImages, customCardSetsLocked, customCardSetsPending, CUSTOM_CARD_HOLD_MS, notifyCardImages, subscribeEntitlement, subscribeFlags, subscribeClub, agendaItemNeedsRole, formatTime, saveOverlayMode, saveStageClockHidden, loadStageClockHidden, saveRevealFaceWhenIdle, loadRevealFaceWhenIdle, loadSpeakerInsertPosition, saveSpeakerInsertPosition, loadSpeakerEnterAction, saveSpeakerEnterAction, addPlan, afterQueue, pendingChanges, findOnAgenda, nameFieldAction, actionLabels, getStageWinners, subscribeStageWinners, clubBadgeState, badgeUnchanged, countSpeakerTimed } from '@toastmaster-timer/shared';
import { getVideoState, setVideoState, applyOverlay, removeOverlay, clearVideoPipelines, isOverlayActive, getBackgroundUrl, getSdkStatus, setLogCallback, getOverlayMode, setOverlayMode, getOverlayTimePosition, setOverlayTimePosition, getOverlayTimeScale, setOverlayTimeScale, OVERLAY_TIME_SCALE_MIN, OVERLAY_TIME_SCALE_MAX, OVERLAY_TIME_SCALE_STEP, isOverlayTimeVisible, setOverlayTimeVisible, setOverlayTimeLabel, setPopoutChangeCallback, setShareChangeCallback, setAppShare, setAppPopout, isAppShareActive, isAppPoppedOut, isVideoOverlayMode, getClubBadgePlacement, setClubBadgePlacement, resetClubBadgePlacement, getZoomParticipants, OVERLAY_MODE_STAGE, notifyCardImagesChanged, preloadBackgroundImages, repaintClubBadge } from '../utils/zoomSdk';
import { useClub } from './useClub';
import { useSoundsAccess } from './useSounds';
import { useTimeInputMode } from './useTimeInputMode';
import { trackEvent } from '../utils/posthog';
import { resolveZoomIdentity } from '../utils/zoomIdentity';

/** Who is on the clock, as far as the name field and role picker care: the row, the name and the role. */
const speakerKey = (rowId, speaker) => (speaker ? [rowId ?? '', speaker.name || '', speaker.role || ''].join('\u0000') : null);

/**
 * Everything the timer tab does, apart from how it looks: the speaker and role
 * being timed, Start / Stop / Continue / Reset / Finish, and every conversation
 * with Zoom about the organizer's video (the overlay pushes, video on/off, the
 * display mode, share and pop-out, where the count-up and the club badge sit).
 *
 * Lifted out of LiveTab unchanged so the redesigned panel (design B, plan 13)
 * can draw the same timer without a second copy of the video logic. Whichever
 * view calls it owns the overlay effect, so exactly one view may call it at a
 * time: two would push to Zoom and poll the SDK twice.
 *
 * @returns {Object} state and handlers for a timer view
 */
export function useLiveTimer() {
  const { isRunning, elapsedTime, currentStatus } = useTimerTick();
  const {
    currentSpeaker,
    readTimerNow,
    startTimer,
    stopTimer,
    resetTimer,
    setCurrentSpeaker,
    updateSpeakerName,
    releaseSpeaker,
    clearActiveSpeaker,
    finishCurrentSpeech,
    roleRules,
    roleOptions,
    agenda,
    activeSpeakerId,
    loadSpeakerFromAgenda,
    addToAgenda,
    updateAgendaItem,
    releasedRowId,
    waitingSpeakerIds,
    setReleasedRowId,
    timesByHand,
    setTimesByHand,
    typedTimes,
    setTypedTimes,
    takeTypedTimes,
    rememberSpeakerDraft,
    recallSpeakerDraft,
  } = useTimer();
  const { showToast } = useToast();

  // The role the picker starts on: Standard Speech, unless this device or its
  // club removed it from the list. A <select> whose value is not among its
  // options shows the first option while the state keeps the removed role, and
  // START then finds no rules for it ("Please set timing rules first").
  const defaultRole = roleOptions.includes('Standard Speech') ? 'Standard Speech' : roleOptions[0] || 'Standard Speech';

  // An agenda row whose role is not one the organizer can pick (#91). The
  // Agenda tab highlights it and asks for the role; nothing here may load it,
  // because loading it would time the speaker under a role nobody chose.
  const needsRole = (item) => agendaItemNeedsRole(item, roleOptions);
  const askForRole = (item) =>
    showToast(`Pick a role for ${item.name || 'this speaker'} on the Agenda tab first`, 'warning');

  // What the name field and the role picker show. With an agenda row loaded
  // these are a staged edit of that row, which only Update (or Enter) writes to
  // the row and the clock together (#168); with none loaded they label the
  // clock as they change, as they always have. A staged edit left behind by a
  // tab switch (this hook's view unmounts) comes back with the same row loaded.
  // The row let go of for a quick timing lives in the timer context for the
  // same reason.
  const [restoredDraft] = useState(() => {
    const draft = recallSpeakerDraft();
    return draft && activeSpeakerId && draft.rowId === activeSpeakerId ? draft : null;
  });
  const [speakerName, setSpeakerName] = useState(restoredDraft ? restoredDraft.name : currentSpeaker?.name || '');
  const [selectedRole, setSelectedRole] = useState(restoredDraft ? restoredDraft.role : currentSpeaker?.role || defaultRole);
  // Where a speaker added on the spot goes, and what Enter does in the name
  // field. Synced settings, shared by both looks and the web Live tab.
  const [speakerInsertPosition, setSpeakerInsertPosition] = useState(loadSpeakerInsertPosition);
  const [speakerEnterAction, setSpeakerEnterAction] = useState(loadSpeakerEnterAction);
  // Custom's times: the speaker's own once Custom is on the clock, so that the
  // fields, the card and START say the same, and a tab switch, which unmounts this
  // tab, loses none (#379); during the speech, first those typed for it that it has
  // not taken yet (#384). Otherwise those set by hand for a Custom role staged on
  // the loaded row, which only Update gives to the speaker, or the role's saved ones.
  const customRules = {
    ...DEFAULT_CUSTOM_RULES,
    ...(currentSpeaker?.role === 'Custom' ? typedTimes || currentSpeaker.rules : (selectedRole === 'Custom' && timesByHand) || roleRules['Custom']),
  };
  // Break Time counts down from this. Not persisted: 10 minutes is the meeting
  // norm, and a club that broke for 5 yesterday should not silently break for
  // 5 forever.
  const [breakSeconds, setBreakSeconds] = useState(DEFAULT_BREAK_SECONDS);
  const timeInputMode = useTimeInputMode();
  const [showEditRulesModal, setShowEditRulesModal] = useState(false);
  const [showCardImagesModal, setShowCardImagesModal] = useState(false);
  const [showSoundsModal, setShowSoundsModal] = useState(false);
  const { lockReason: soundsLockReason } = useSoundsAccess();
  // Bumped whenever a custom card image is uploaded or reset, so the overlay
  // effect below re-pushes whatever is currently showing with the new artwork.
  const [cardImagesGeneration, setCardImagesGeneration] = useState(0);

  // Custom card images load from IndexedDB asynchronously at startup; until
  // then a selected custom set resolves to the built-in fallback. Bump the
  // generation once they are in so the overlay re-pushes the real artwork.
  useEffect(() => {
    let cancelled = false;
    initCardImages().then(() => {
      if (!cancelled) setCardImagesGeneration((generation) => generation + 1);
    });
    return () => { cancelled = true; };
  }, []);

  // The club's card set arrives, changes or goes away while the app is open.
  // Drop the decoded frames and re-push, as the picker does after a change.
  useEffect(() => subscribeCardImages(() => {
    notifyCardImagesChanged();
    preloadBackgroundImages();
    setCardImagesGeneration((generation) => generation + 1);
  }), []);

  // Custom card sets lock and unlock with the plan (customCardSetsLocked), and
  // at load a custom card is held back as Classic until that is known
  // (customCardSetsPending). Either moving — the answer arriving at load, the
  // hold running out offline, a purchase, a club joined or left — changes the
  // card on show between the organizer's set and Classic, so tell the card
  // subscribers (the one above re-pushes) exactly as a pick would.
  useEffect(() => {
    const heldBack = () => customCardSetsLocked() || customCardSetsPending();
    let held = heldBack();
    const recheck = () => {
      const now = heldBack();
      if (now === held) return;
      held = now;
      notifyCardImages();
    };
    const stops = [subscribeEntitlement(recheck), subscribeFlags(recheck), subscribeClub(recheck)];
    const holdEnd = setTimeout(recheck, CUSTOM_CARD_HOLD_MS + 50);
    return () => {
      clearTimeout(holdEnd);
      stops.forEach((stop) => stop());
    };
  }, []);

  // The club's badge is drawn into the frame when a card is pushed, so a badge
  // that changes after the push stays off the video: at load the `pro` flag and
  // the club arrive with the session and the logo decodes after that, and a
  // refresh can rename the club or move its badge. Counted here, beside the
  // card's own recheck above, so that when both move in one breath (the flags
  // landing) React runs one render and the video gets one push.
  const [badgeGeneration, setBadgeGeneration] = useState(0);
  useEffect(() => {
    let badge = clubBadgeState();
    const recheck = () => {
      const now = clubBadgeState();
      if (badgeUnchanged(badge, now)) return;
      badge = now;
      setBadgeGeneration((generation) => generation + 1);
    };
    const stops = [subscribeFlags(recheck), subscribeClub(recheck)];
    return () => stops.forEach((stop) => stop());
  }, []);

  const [videoState, setVideoStateLocal] = useState(null); // null = unknown, true = on, false = off
  // A clear is in flight. Disables both the eraser and RESET, because in Timer +
  // Camera the wait is Zoom's confirmation dialog, and a second press behind the
  // first would raise a second dialog for a background already on its way out.
  const [isClearingVideo, setIsClearingVideo] = useState(false);
  // Bumped by anything that hands the video back — the clear button, RESET.
  // Guarantees the overlay effect re-runs exactly once afterwards, which is the
  // run it skips — see clearTimerFromVideo.
  const [clearGeneration, setClearGeneration] = useState(0);

  // What the app itself is doing, mirrored from the SDK so Zoom's own controls
  // move these too. Seeded from the module because it outlives this component:
  // switching tabs unmounts the Live tab without ending a share.
  const [isSharing, setIsSharing] = useState(isAppShareActive);
  const [isPoppedOut, setIsPoppedOut] = useState(isAppPoppedOut);
  const [isEnablingVideo, setIsEnablingVideo] = useState(false);
  const [previewColor, setPreviewColor] = useState(null);
  // Unlike the mode itself, this preference is remembered: it is a club's stance
  // on whether a ticking clock helps or distracts their speakers.
  const [stageClockHidden, setStageClockHidden] = useState(loadStageClockHidden);

  // Whether the video modes hand the organizer their face back between speeches.
  // On by default; off restores the older always-on behavior for clubs that want
  // the color up for the whole meeting.
  const [revealFaceWhenIdle, setRevealFaceWhenIdle] = useState(loadRevealFaceWhenIdle);

  // Seeded from the SDK module, which resolves the organizer's saved mode
  // itself at load time. The menu and the pipeline must never disagree about
  // the mode: showing "Timer + Camera" while the module pushes card-mode
  // filters is a full card over the organizer's face.
  const [overlayMode, setOverlayModeLocal] = useState(getOverlayMode);

  // Where the count-up sits on the pushed frame, mirrored from the SDK module
  // so the drag badge follows the pointer without a bridge push per move.
  const [readoutPosition, setReadoutPosition] = useState(getOverlayTimePosition);
  const [readoutScale, setReadoutScale] = useState(getOverlayTimeScale);
  const [readoutVisible, setReadoutVisible] = useState(isOverlayTimeVisible);

  // The club's badge: its kit comes from the club cache, its placement from
  // this device. Mirrored into state for the same reason the readout is — the
  // drag handle has to follow the pointer without a bridge push per move.
  const { kit: clubKit } = useClub();
  const [badgePlacement, setBadgePlacement] = useState(getClubBadgePlacement);
  const badgeOnCards = Boolean(clubKit?.showOnCards);
  // Winners the POLL tab's "Show on Stage" put up, for this device's stage only.
  const pollWinners = useSyncExternalStore(subscribeStageWinners, getStageWinners, getStageWinners);

  /** Follow the drag live; hand the move to Zoom only on release. */
  const handleBadgePlacementChange = (position, { commit } = {}) => {
    setBadgePlacement((current) => ({ ...current, ...position }));
    if (commit) {
      const applied = setClubBadgePlacement(position);
      setBadgePlacement(applied);
      (window.requestIdleCallback || setTimeout)(() => trackEvent('brand_badge_moved', {
        x: Math.round(applied.x * 100) / 100,
        y: Math.round(applied.y * 100) / 100,
        scale: Math.round(applied.scale * 100) / 100,
        was_reset: false,
        overlay_mode: overlayMode,
      }));
    }
  };

  const handleAdjustBadgeScale = (direction) => {
    setBadgePlacement(setClubBadgePlacement({ scale: badgePlacement.scale + direction * 0.02 }));
  };

  const handleToggleBadgeVisible = () => {
    setBadgePlacement(setClubBadgePlacement({ visible: !badgePlacement.visible }));
  };

  /** Back to wherever the club's admin put it; this device's move is dropped. */
  const handleResetBadgePlacement = () => {
    setBadgePlacement(resetClubBadgePlacement());
    (window.requestIdleCallback || setTimeout)(() => trackEvent('brand_badge_moved', {
      was_reset: true,
      overlay_mode: overlayMode,
    }));
  };

  /** Follow the drag live; hand the position to Zoom only on release. */
  const handleReadoutPositionChange = (position, { commit } = {}) => {
    setReadoutPosition(position);
    if (commit) {
      setOverlayTimePosition(position);
      (window.requestIdleCallback || setTimeout)(() => trackEvent('readout_position_moved', {
        x: Math.round(position.x * 100) / 100,
        y: Math.round(position.y * 100) / 100,
        overlay_mode: overlayMode,
      }));
    }
  };

  /**
   * One +/- press; the SDK clamps and reports what it actually applied. Rounded
   * to a hundredth: 0.18 + 3 × 0.09 in floating point can stop a hair short of
   * the largest size, which would leave + enabled with nothing to do.
   */
  const handleAdjustReadoutScale = (direction) => {
    const applied = setOverlayTimeScale(Math.round((readoutScale + direction * OVERLAY_TIME_SCALE_STEP) * 100) / 100);
    setReadoutScale(applied);
    (window.requestIdleCallback || setTimeout)(() => trackEvent('readout_scale_adjusted', {
      scale: Math.round(applied * 100) / 100,
      overlay_mode: overlayMode,
    }));
  };

  const handleToggleReadoutVisible = () => {
    const visible = !readoutVisible;
    setReadoutVisible(visible);
    setOverlayTimeVisible(visible);
    (window.requestIdleCallback || setTimeout)(() => trackEvent('readout_visibility_toggled', {
      visible,
      overlay_mode: overlayMode,
    }));
  };

  // A speech is under way. A pause counts as active — the speech is on hold, not
  // over — which is why this tracks elapsedTime rather than isRunning alone.
  const speechActive = isRunning || elapsedTime > 0;

  // The agenda row the timer is on, if it is still on the agenda.
  const loadedRow = activeSpeakerId ? agenda.find((item) => item.id === activeSpeakerId) || null : null;

  // The role the timer uses: the loaded row's until Update, whatever the role
  // picker holds; a quick timing takes the picker's at once. The rules line and
  // the stage (which the meeting may see) say this one, not a staged one.
  const roleOnClock = loadedRow && currentSpeaker ? currentSpeaker.role : selectedRole;

  // Keep a staged edit where a remount can find it (see restoredDraft).
  useEffect(() => {
    const changes = pendingChanges({ row: loadedRow, name: speakerName, role: selectedRole });
    rememberSpeakerDraft(changes ? { rowId: loadedRow.id, name: speakerName, role: selectedRole } : null);
  }, [loadedRow, speakerName, selectedRole, rememberSpeakerDraft]);

  // The selected role left the list (removed in Edit Rules, or by a club
  // publish): move to the default rather than leave START with no rules. Never
  // under a speech in progress, which carries its own rules on the speaker.
  //
  // Except for an agenda row that now needs a role: moving it to the default
  // would time that speaker under a role nobody picked, which is the guess #91
  // removed. Let go of the row instead, and say where its role is picked. The
  // pickers and FINISH refuse such a row before it loads; this catches a row
  // whose role goes away while it is up.
  useEffect(() => {
    if (speechActive || roleOptions.length === 0 || roleOptions.includes(selectedRole)) return;
    const activeItem = activeSpeakerId ? agenda.find((item) => item.id === activeSpeakerId) : null;
    if (activeItem && needsRole(activeItem)) {
      clearActiveSpeaker();
      setSpeakerName('');
      setSelectedRole(defaultRole);
      setCurrentSpeaker({ name: '', role: defaultRole });
      askForRole(activeItem);
      return;
    }
    setSelectedRole(defaultRole);
    setCurrentSpeaker({ name: speakerName || '', role: defaultRole });
  }, [speechActive, roleOptions, selectedRole, defaultRole, speakerName, setCurrentSpeaker, activeSpeakerId, agenda, clearActiveSpeaker, showToast]);

  // Whether a color belongs on the organizer's tile right now. The video modes
  // run only while a speech is being timed: nothing before START, nothing once it
  // is finished or reset, so the organizer gets their normal video back between
  // speakers rather than a card sitting on them for the whole meeting. Clubs that
  // prefer the old always-on behavior turn the reveal-when-idle option off.
  //
  // A held preview swatch counts too, or the preview buttons would do nothing
  // while the timer sits idle.
  const wantsColorNow = speechActive || Boolean(previewColor) || !revealFaceWhenIdle;

  // The color that belongs on the tile: a held preview swatch wins over the
  // timer's own status, which is the point of previewing.
  const desiredStatus = previewColor || currentStatus || 'blue';

  // Debug panel state - collapsed by default, remember user preference in localStorage
  const [debugPanelExpanded, setDebugPanelExpanded] = useState(() => {
    const saved = localStorage.getItem('debugPanelExpanded');
    return saved ? saved === 'true' : false; // Default to collapsed
  });
  const [sdkStatus, setSdkStatus] = useState(null);
  const [lastError, setLastError] = useState(null);
  const [debugLogs, setDebugLogs] = useState([]);
  const initializedRef = useRef(false);
  const isLocalNameEdit = useRef(false);
  const lastClearGenerationRef = useRef(0);
  // What the overlay effect last saw, for cardDueNow: the swatch held up, and
  // whether the video was cleared with no color asked for since.
  const heldSwatchRef = useRef(null);
  const videoClearedRef = useRef(false);

  // Desktop only. Outside Zoom nothing is granted, so offer it anyway rather than
  // hiding a button the whole stage layout is being developed around.
  const canPopout =
    !sdkStatus?.available || !sdkStatus?.missingApis?.some((api) => api.name === 'appPopout');

  // Nothing to report: connected, and this client offers every API we call.
  const sdkHealthy =
    sdkStatus?.initialized &&
    sdkStatus?.available &&
    sdkStatus?.sdkExists &&
    sdkStatus?.missingApis?.length === 0;

  // Save expanded state to localStorage
  const toggleDebugPanel = () => {
    const newState = !debugPanelExpanded;
    setDebugPanelExpanded(newState);
    localStorage.setItem('debugPanelExpanded', String(newState));
  };

  // Add log entry
  const addDebugLog = (message, type = 'info') => {
    const timestamp = new Date().toLocaleTimeString();
    const logEntry = { timestamp, message, type };
    setDebugLogs(prev => {
      const newLogs = [...prev, logEntry];
      // Keep only last 100 logs to prevent memory issues
      return newLogs.slice(-100);
    });
  };


  // Initialize currentSpeaker on mount if it's null. A layout effect, so it runs
  // before anyone can use the role picker. As a plain effect it ran a moment after
  // the draw and replaced a role picked in between.
  useLayoutEffect(() => {
    if (!initializedRef.current && !currentSpeaker && selectedRole && roleRules && Object.keys(roleRules).length > 0) {
      // Initialize with default role (Standard Speech)
      // setCurrentSpeaker will automatically add rules from roleRules
      setCurrentSpeaker({
        name: '',
        role: selectedRole,
      });
      initializedRef.current = true;
    }
  }, [roleRules, selectedRole, currentSpeaker, setCurrentSpeaker]); // Include all dependencies

  // Update local state when currentSpeaker changes.
  // START sets the loaded speaker again (a new object, same row, name and role),
  // which must not wipe an edit staged for Update; any other change refills the
  // fields. Seeded so a draft restored on mount survives the first run.
  const syncedSpeakerRef = useRef(restoredDraft ? speakerKey(activeSpeakerId, currentSpeaker) : null);
  useEffect(() => {
    if (currentSpeaker) {
      const key = speakerKey(activeSpeakerId, currentSpeaker);
      const keepDraft =
        Boolean(activeSpeakerId) &&
        syncedSpeakerRef.current === key &&
        Boolean(pendingChanges({ row: loadedRow, name: speakerName, role: selectedRole }));
      syncedSpeakerRef.current = key;
      if (!keepDraft) {
        if (!isLocalNameEdit.current) {
          setSpeakerName(currentSpeaker.name || '');
        }
        setSelectedRole(currentSpeaker.role);
      }
      isLocalNameEdit.current = false;
      // A break loaded from the agenda carries its length in its rules; the
      // picker has to show that length, not whatever was picked last.
      if (currentSpeaker.role === BREAK_ROLE && currentSpeaker.rules?.red) {
        setBreakSeconds(currentSpeaker.rules.red);
      }
    } else {
      setSpeakerName('');
      setSelectedRole(defaultRole);
    }
  }, [currentSpeaker]);

  // Set up log callback for zoomSdk
  useEffect(() => {
    setLogCallback(addDebugLog);
    addDebugLog('Debug panel initialized', 'info');
    return () => setLogCallback(null);
  }, []);

  // Follow Zoom's own controls. The organizer can pop the app out from the
  // ellipsis menu or stop a share from the sharing toolbar, neither of which goes
  // near our buttons — so the stage reads these rather than what it last asked
  // for. Both are just state now: docking no longer means leaving the stage, any
  // more than stopping a share does.
  useEffect(() => {
    setPopoutChangeCallback(setIsPoppedOut);
    setShareChangeCallback(setIsSharing);
    return () => {
      setPopoutChangeCallback(null);
      setShareChangeCallback(null);
    };
  }, []);

  // Check SDK status on mount and periodically
  useEffect(() => {
    const updateSdkStatus = () => {
      try {
        const status = getSdkStatus();
        setSdkStatus(status);

        // Set error if SDK is not available or key functions are missing
        if (status.lastError) {
          setLastError(status.lastError);
        } else if (!status.initialized) {
          setLastError('Zoom SDK not initialized');
        } else if (!status.available) {
          setLastError('Zoom SDK not available - Make sure you are running inside Zoom client');
        } else if (!status.hasSetVideoFilter) {
          setLastError('setVideoFilter is not available. Available methods: ' + (status.availableMethods?.join(', ') || 'none'));
        } else {
          setLastError(null);
        }
      } catch (error) {
        console.error('Failed to get SDK status:', error);
        setLastError('Failed to get SDK status: ' + error.message);
      }
    };

    // Check immediately
    updateSdkStatus();

    // Update periodically every 2 seconds
    const interval = setInterval(updateSdkStatus, 2000);

    return () => clearInterval(interval);
  }, []);

  // Check video state on mount and periodically
  useEffect(() => {
    const checkVideoState = async () => {
      try {
        const videoStateResult = await getVideoState();
        // Only update if we got a definitive answer (true or false)
        // null means we can't determine, so don't update the state
        if (videoStateResult !== null) {
          setVideoStateLocal(videoStateResult);
        }
      } catch (error) {
        console.error('Failed to check video state:', error);
        setLastError('Failed to check video state: ' + error.message);
        // Don't update state on error - keep current state
      }
    };

    // Check immediately
    checkVideoState();

    // Check periodically every 2-3 seconds
    const interval = setInterval(checkVideoState, 2500);

    return () => clearInterval(interval);
  }, []);

  // Owns what the video modes have on screen. Stage modes are excluded: they push
  // no pixels, and removeOverlay there would tear down the share or the
  // popped-out window itself.
  useEffect(() => {
    heldSwatchRef.current = previewColor;
    // The run triggered by a clear — the eraser, or RESET: leave the video as it
    // was just cleared to. Bumping the generation is what makes this run happen at
    // all, so the skip is always consumed and never swallows a later push.
    videoClearedRef.current = lastClearGenerationRef.current !== clearGeneration;
    if (videoClearedRef.current) {
      lastClearGenerationRef.current = clearGeneration;
      return;
    }
    if (!isVideoOverlayMode(overlayMode)) return;
    if (wantsColorNow) {
      // A held swatch previews everything a live speech will show, the
      // count-up included, so the organizer can place and size it before
      // anyone speaks. While the timer runs, TimerContext owns the label.
      if (previewColor && !isRunning) {
        setOverlayTimeLabel(formatTime(getDisplaySeconds(elapsedTime, currentSpeaker?.rules)));
      } else if (!speechActive) {
        // Idle with no swatch held: nothing to count, so no readout.
        setOverlayTimeLabel(null);
      }
      const imageUrl = getBackgroundUrl(desiredStatus);
      // A custom card is a data: URL that can run to a megabyte; never log it whole.
      addDebugLog(`Applying overlay: ${desiredStatus} -> ${imageUrl.startsWith('data:') ? 'custom image' : imageUrl}`, 'info');
      // Usually redundant with TimerContext's own push on status change;
      // applyOverlay joins it onto that push while it is queued or running,
      // so the duplicate costs no second SDK call.
      applyOverlay(imageUrl);
      // Idle, so the organizer gets their video back: whichever pipeline holds
      // the card comes off, and neither is touched when nothing of ours is up.
      // Not on mount, not on a speaker change, not on arriving in a mode with
      // nothing showing — each of those would otherwise cost a confirmation
      // dialog in camera mode, or delete the user's own video filter in card.
    } else if (isOverlayActive()) {
      addDebugLog('Removing overlay (no speech in progress)', 'info');
      // A preview may have set the readout; the teardown must not leave it
      // behind for the next push. Clearing never re-pushes on its own.
      setOverlayTimeLabel(null);
      removeOverlay();
    }
    // previewColor is listed on its own because desiredStatus can hide a
    // swatch change: previewing the color the timer already shows.
    // cardImagesGeneration re-runs the push when the artwork behind the same
    // status changes; the already-showing guard sees a new URL and pushes it.
  }, [overlayMode, wantsColorNow, desiredStatus, previewColor, clearGeneration, cardImagesGeneration]);

  // Repaint the badge on what the video already shows. After the effect above,
  // so a card it pushes in the same render is queued first and carries the
  // badge itself; repaintClubBadge waits behind it and then has nothing to do.
  // Nothing of ours on the video, nothing repainted: it never puts a card up.
  useEffect(() => {
    if (badgeGeneration === 0) return;
    repaintClubBadge();
  }, [badgeGeneration]);

  // Log when status changes
  useEffect(() => {
    if (currentStatus) {
      addDebugLog(`Timer status changed to: ${currentStatus}`, 'info');
    }
  }, [currentStatus]);

  // Clear preview when the timer starts running
  useEffect(() => {
    if (isRunning) setPreviewColor(null);
  }, [isRunning]);

  // Log when timer starts/stops
  useEffect(() => {
    if (isRunning) {
      addDebugLog('Timer started', 'info');
    } else if (isRunning === false && elapsedTime === 0) {
      addDebugLog('Timer stopped/reset', 'info');
    }
  }, [isRunning]);

  const handleSpeakerChange = (name) => {
    setSpeakerName(name || '');
    // A loaded row's name is staged until Update; only a quick timing labels the
    // clock as it is typed.
    if (loadedRow) return;
    isLocalNameEdit.current = true;
    updateSpeakerName(name || '');
  };

  const handleSelectSuggestion = (item) => {
    if (needsRole(item)) {
      askForRole(item);
      return;
    }
    setSpeakerName(item.name);
    setSelectedRole(item.role);
    // Picking someone off the agenda has to make them the *active* agenda
    // speaker, not just copy their name across. Without that link the timer has
    // no idea where in the running order it is: finishing cannot advance to the
    // next speaker, and the item is never ticked off as done.
    if (item.id && agenda.some((entry) => entry.id === item.id)) {
      loadSpeakerFromAgenda(item.id);
      return;
    }
    const rules = item.role === 'Custom' ? rulesFor('Custom') : undefined;
    setCurrentSpeaker({ name: item.name, role: item.role, ...(rules && { rules }) });
  };

  /** The rules a role carries on the speaker: Custom's if set by hand here, Break's from its length. */
  const rulesFor = (role) =>
    role === 'Custom' ? (selectedRole === 'Custom' && timesByHand) || undefined : role === BREAK_ROLE ? deriveBreakRules(breakSeconds) : undefined;

  /**
   * Put a speaker on the agenda from the add panel (or "Save to the agenda", or
   * Enter with the setting on "add"), and make them current.
   *
   * Right after the loaded row, or the row let go of for a quick timing, unless
   * the setting says at the end (#168: Table Topics speakers are picked on the
   * spot and speak next). Never onto the timer while a speech is in progress:
   * that speech, its clock, colour and video carry on, and FINISH moves to them.
   *
   * Shared by the stage picker, the panel and design B's popover, which is the
   * point: the places you can add a speaker should not disagree about where
   * they go.
   *
   * @param {string} name
   * @param {string} [role] - the add panel's own role; the picker's otherwise
   */
  const handleAddSpeaker = (name, role = selectedRole) => {
    const typed = (name || '').trim();
    if (!typed) return;
    if (findOnAgenda(agenda, typed)) {
      showToast(`${typed} is already on the agenda`, 'info');
      return;
    }
    // During a speech the new speaker waits behind those already waiting, so
    // they speak in the order added; otherwise they go on the timer right after
    // the row shown.
    const anchorId = loadedRow?.id ?? releasedRowId;
    const plan = addPlan({
      speechActive,
      insertPosition: speakerInsertPosition,
      anchorId: speechActive ? afterQueue(agenda, anchorId, waitingSpeakerIds) : anchorId,
    });
    const rules = rulesFor(role);
    addToAgenda({ name: typed, role, ...(rules && { rules }) }, plan);
    showToast(
      !plan.activate && plan.insertAfter && loadedRow
        ? `${typed} comes up after this speech`
        : `Added ${typed} to the agenda`,
      'success'
    );
    (window.requestIdleCallback || setTimeout)(() => trackEvent('stage_speaker_added', {
      role,
      overlay_mode: overlayMode,
      inserted: plan.insertAfter ? 'after' : 'end',
      activated: plan.activate,
    }));
  };

  /** The stage picker's agenda list. A row that needs a role stays where it is. */
  const handleSelectAgendaSpeaker = (id) => {
    const item = agenda.find((entry) => entry.id === id);
    if (item && needsRole(item)) {
      askForRole(item);
      return;
    }
    // Picking a row shows that row, even the one already loaded with an edit
    // staged on it, as picking it from the name field's suggestions does.
    if (item) {
      setSpeakerName(item.name || '');
      setSelectedRole(item.role);
    }
    loadSpeakerFromAgenda(id);
  };

  /**
   * Write the staged name and role to the loaded row and to the clock together,
   * the role's rules included, without moving the row or touching the speech.
   */
  const handleUpdate = () => {
    const changes = pendingChanges({ row: loadedRow, name: speakerName, role: selectedRole });
    if (!changes) return;
    const name = changes.name ?? loadedRow.name;
    const role = changes.role ?? loadedRow.role;
    // A rename brings no rules, which leaves the row's own and those on the clock alone.
    const rules = changes.role && rulesFor(role);
    updateAgendaItem(loadedRow.id, { name, role, ...(rules && { rules }) });
    showToast(`Updated ${name} on the agenda`, 'success');
  };

  /** Drop the staged edit: the fields go back to the loaded row, nothing saved. */
  const handleUndo = () => {
    if (!loadedRow) return;
    setSpeakerName(loadedRow.name || '');
    setSelectedRole(loadedRow.role);
  };

  /**
   * Enter in the name field does what its primary button does: Update by
   * default, or add the typed name as a new speaker with the setting on "add".
   * Nothing with no row loaded: the field only labels the timer then.
   */
  const handleCommitSpeakerName = () => {
    const action = nameFieldAction({
      agenda,
      loadedRowId: loadedRow?.id ?? null,
      name: speakerName,
      role: selectedRole,
      enterAction: speakerEnterAction,
    });
    if (action === 'add') {
      handleAddSpeaker(speakerName, selectedRole);
      handleUndo();
    } else if (action === 'update') {
      handleUpdate();
    }
  };

  /**
   * Let go of the loaded row and time whoever is speaking off the agenda. The
   * row stays where it is, not ticked off; the role on the clock stays.
   */
  const handleSwitchToQuickTiming = () => {
    if (!loadedRow) return;
    setReleasedRowId(loadedRow.id);
    setSpeakerName('');
    // Before a speech, the row's own times stay with the row.
    if (speechActive) {
      clearActiveSpeaker();
      updateSpeakerName('');
    } else {
      releaseSpeaker();
    }
    (window.requestIdleCallback || setTimeout)(() => trackEvent('quick_timing_switched', { overlay_mode: overlayMode }));
  };

  /**
   * Load the row let go of for a quick timing, as picking it from the list does.
   * Not while that timing is under way: loading resets the clock, and the
   * speech would go unreported (actionLabels offers no button then either).
   */
  const handleBackToAgenda = () => {
    if (releasedRowId && !speechActive) handleSelectAgendaSpeaker(releasedRowId);
  };

  /** Put the quick-timed name on the agenda, under the role shown. */
  const handleSaveToAgenda = () => {
    if (loadedRow) return;
    handleAddSpeaker(speakerName, selectedRole);
  };

  const handleSpeakerInsertPositionChange = (position) => {
    setSpeakerInsertPosition(position);
    saveSpeakerInsertPosition(position);
  };

  const handleSpeakerEnterActionChange = (action) => {
    setSpeakerEnterAction(action);
    saveSpeakerEnterAction(action);
  };

  const handleRoleChange = (role) => {
    const previousRole = selectedRole;
    setSelectedRole(role);
    if (previousRole !== role) setTimesByHand(null);
    // Custom and Break carry their rules on the speaker: Custom's are edited by
    // hand, Break's are derived from the length picked below.
    const rules = rulesFor(role);
    if (role === BREAK_ROLE) {
      // A break called mid-agenda interrupts the running order, it does not
      // stand in for whoever was loaded: detach so finishing the break neither
      // completes that speaker's slot nor advances past them. At once, not
      // staged: the row itself is left as it was.
      clearActiveSpeaker();
      setCurrentSpeaker({
        name: (loadedRow ? currentSpeaker?.name : speakerName) || '',
        role,
        ...(rules && { rules }),
      });
    } else if (!loadedRow) {
      // A quick timing: the clock takes the role now, even with no name.
      setCurrentSpeaker({
        name: speakerName || '',
        role,
        ...(rules && { rules }),
      });
    }
    // With a row loaded, any other role is staged with the name until Update.
    // Track role change
    if (previousRole !== role) {
      (window.requestIdleCallback || setTimeout)(() => trackEvent('speaker_role_changed', {
        previous_role: previousRole,
        new_role: role
      }));
    }
  };

  const handleCustomRuleChange = (field, value) => {
    const newRules = { ...customRules, [field]: value };
    // Typed back to the saved times, none are set by hand.
    setTimesByHand(timingFor({ role: 'Custom', rules: newRules }, roleRules).savedTimes ? null : newRules);
    // If Custom is on the clock, update immediately (name is optional). A Custom
    // role staged for a loaded row takes these rules on Update instead.
    if (selectedRole !== 'Custom' || (loadedRow && currentSpeaker?.role !== 'Custom')) return;
    if (speechActive) {
      // Setting the speaker would end their speech (#384). A swatch held up in a
      // pause gives way, as on CONTINUE: what shows is the speech's own colour.
      setTypedTimes(newRules);
      setPreviewColor(null);
    } else {
      setCurrentSpeaker({
        name: (loadedRow ? currentSpeaker?.name : speakerName) || '',
        role: 'Custom',
        rules: newRules,
      });
    }
  };

  // Helper to format seconds as readable time
  const formatTimeReadable = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins === 0) {
      return `${secs} second${secs !== 1 ? 's' : ''}`;
    }
    if (secs === 0) {
      return `${mins} minute${mins !== 1 ? 's' : ''}`;
    }
    return `${mins} min ${secs} sec`;
  };

  // The rules the timer uses: a role staged for a loaded row shows in the Update
  // button, and here only once it is saved.
  const roleExplanation = useMemo(() => {
    const rules = roleRules[roleOnClock] || DEFAULT_ROLE_RULES[roleOnClock] || DEFAULT_ROLE_RULES['Standard Speech'];
    return `Green: ${formatTimeReadable(rules.green)}, Yellow: ${formatTimeReadable(rules.yellow)}, Red: ${formatTimeReadable(rules.red)}`;
  }, [roleOnClock, roleRules]);

  // Spelled in time-left terms, because that is what the countdown shows.
  const breakExplanation = useMemo(() => {
    const rules = deriveBreakRules(breakSeconds);
    return `Counts down from ${formatTimeReadable(rules.red)}. Green when ${formatTimeReadable(rules.red - rules.green)} left, yellow when ${formatTimeReadable(rules.red - rules.yellow)} left, red when time is up.`;
  }, [breakSeconds]);

  // Just the state: the overlay effect pushes the swatch and, when it is toggled
  // back off, takes it down again. Pushing from here as well used to fight that
  // effect, which reapplied the timer's own status a render later. Times typed a
  // moment ago go on the clock first, or their colour would cover the swatch.
  const handlePreviewColor = (color) => {
    takeTypedTimes();
    setPreviewColor((held) => (held === color ? null : color));
  };

  /** Pick a break length; the phase thresholds re-derive from it. */
  const handleBreakDurationChange = (seconds) => {
    setBreakSeconds(seconds);
    setCurrentSpeaker({
      name: speakerName || '',
      role: BREAK_ROLE,
      rules: deriveBreakRules(seconds),
    });
    (window.requestIdleCallback || setTimeout)(() => trackEvent('break_duration_changed', {
      seconds,
    }));
  };

  const handleStart = () => {
    // With a row loaded the field and the role picker may hold a staged edit,
    // which only Update writes: START times the speaker as loaded, and never
    // writes to the agenda.
    const name = (loadedRow ? currentSpeaker?.name : speakerName) || '';
    const role = loadedRow && currentSpeaker ? currentSpeaker.role : selectedRole;
    // Speaker name is optional, but validate custom rules if Custom role is selected
    if (role === 'Custom') {
      // Validate custom rules
      if (!timesInOrder(customRules)) {
        showToast('Invalid timing rules. Green must be > 0, Yellow must be > Green, and Red must be > Yellow.', 'error');
        return;
      }
    }
    // Ensure current speaker is set with correct rules: hand-edited for
    // Custom, derived from the picked length for Break, the role's own
    // otherwise.
    const rules =
      role === 'Custom'
        ? customRules
        : role === BREAK_ROLE
          ? deriveBreakRules(breakSeconds)
          : roleRules[role];
    if (!rules) {
      showToast('Please set timing rules first', 'warning');
      return;
    }

    // Always set current speaker before starting timer
    setCurrentSpeaker({
      name,
      role,
      ...((role === 'Custom' || role === BREAK_ROLE) && { rules }),
    });

    startTimer();

    // Track timer started event. audience_size is the meeting's head count
    // read at START (people join after the app opens); it is left out when
    // Zoom withholds the list (non-host), there's no SDK, or the read fails.
    // The speaker's name stays here: only how many were timed so far goes out,
    // counted per meeting, which is why this waits for the session's answer.
    (window.requestIdleCallback || setTimeout)(() => {
      Promise.all([
        getZoomParticipants().catch(() => ({ participants: [], restricted: true })),
        resolveZoomIdentity(),
      ])
        .then(([{ participants, restricted }, { meetingId }]) => trackEvent('timer_started', {
          role,
          timing_rules: {
            green: rules.green,
            yellow: rules.yellow,
            red: rules.red
          },
          ...countSpeakerTimed({ name, role, meetingId }),
          ...(!restricted && participants.length > 0 && { audience_size: participants.length }),
        }));
    });
  };

  const handleContinue = () => {
    // Continue is the same as start - it resumes the timer
    startTimer();
    // Track timer continued (resumed)
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_continued', {
      elapsed_time: elapsedTime
    }));
  };

  const handleStop = () => {
    stopTimer();
    // Track timer stopped
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_stopped', {
      elapsed_time: elapsedTime,
      final_status: currentStatus,
      role: currentSpeaker?.role || 'Unknown'
    }));
  };

  /**
   * Put the timer back to zero, and put the tile back to whatever this organizer
   * has said idle should look like.
   *
   * Undoing a speech that should not have been started has to undo what the
   * meeting could see of it, so RESET has always owned the tile as well as the
   * clock. What it must not own is which of the two idle states that means. It
   * used to strip the tile outright, on the grounds that the reveal-when-idle
   * preference governs the automatic reveals between speeches and not a button
   * press — but the organizer who turned that preference off did so to keep the
   * color up for the whole meeting, and stripping their tile hands them the one
   * thing they opted out of. So both halves are asked here:
   *
   * - Reveals on: the video comes back whole, their own background included.
   *   This is the eraser's path, in silence, and it costs the same confirmation
   *   dialog in Timer + Camera.
   * - Reveals off: the tile returns to the blue card. Unconditionally, unlike
   *   resetTimer's own handling — which is why the video is skipped there and
   *   decided here. That gate exists because resetTimer also runs on every
   *   speaker and role change, where pushing an overlay nothing is displaying
   *   would spend a multi-MB bridge transfer for no visible effect. A button
   *   press is exactly the ask it withholds it for: after the eraser, or before
   *   the meeting's first speech, RESET is how the card comes back.
   */
  const handleReset = async () => {
    const previousElapsedTime = elapsedTime;
    const previousStatus = currentStatus;
    // Either branch below owns the video, so resetTimer must not also reach for
    // it: two removals in flight at once is a confirmation dialog for a
    // background that has already gone.
    resetTimer({ skipVideo: true });
    // The shared speaker too, not just the field: both looks unmount the timer
    // tab on a tab switch and seed the field from the shared speaker when it
    // comes back, so a name left there reappeared and START timed them under it.
    // Its agenda row goes with it, as on FINISH (see releaseSpeaker).
    setSpeakerName('');
    releaseSpeaker();
    // Track timer reset
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_reset', {
      previous_elapsed_time: previousElapsedTime,
      previous_status: previousStatus,
      reveal_face_when_idle: revealFaceWhenIdle
    }));
    if (!revealFaceWhenIdle) {
      // A held swatch outranks the timer's own status everywhere the color is
      // decided, so a preview left up would paint straight back over the card.
      // RESET is a return to the starting state; a swatch does not survive it.
      setPreviewColor(null);
      if (isVideoOverlayMode(overlayMode)) {
        addDebugLog('Reset with reveal-when-idle off: returning the tile to blue', 'info');
        applyOverlay(getBackgroundUrl('blue'), { trigger: 'reset' });
      }
      return;
    }
    // Silent when it works: the timer reading 00:00 with the tile back to normal
    // is its own confirmation, and RESET is pressed often enough that a toast per
    // press is noise. Anything that went wrong, or that the organizer has to fix
    // in Zoom themselves, is still reported.
    await clearTimerFromVideo({ announceSuccess: false, trigger: 'reset' });
  };

  // Says what RESET will do to the video, because that half of it now depends on
  // a preference set two clicks away in the mode menu — and the two outcomes are
  // opposites. Stage modes leave the camera alone entirely, so they get neither
  // promise.
  const resetTooltip = isVideoOverlayMode(overlayMode)
    ? `Reset the timer to 00:00, clear the current speaker, and ${
        revealFaceWhenIdle ? 'hand your own background back' : 'put the blue timer card back on your video'
      }`
    : 'Reset the timer to 00:00 and clear the current speaker';

  const handleFinish = () => {
    const currentAgendaId = activeSpeakerId;
    // Captured before finishing resets the speaker: a break ending is the
    // meeting pausing, not advancing, so the next speaker is never auto-loaded
    // off the back of one — the organizer resumes the agenda when the room is
    // back.
    const wasBreak = Boolean(currentSpeaker?.rules?.countdown);
    finishCurrentSpeech();

    // Auto-load next uncompleted speaker from agenda
    if (currentAgendaId && !wasBreak) {
      const currentIndex = agenda.findIndex(item => item.id === currentAgendaId);
      const nextSpeaker = agenda.slice(currentIndex + 1).find(item => !item.completed);
      // Next up has no role the organizer picked (#91): leave them unloaded
      // rather than time them under whatever role is showing, and say why the
      // running order stopped. Not skipped either: the order is the club's.
      if (nextSpeaker && needsRole(nextSpeaker)) {
        askForRole(nextSpeaker);
      } else if (nextSpeaker) {
        loadSpeakerFromAgenda(nextSpeaker.id);
        setSpeakerName(nextSpeaker.name || '');
        setSelectedRole(nextSpeaker.role);
        return;
      }
    }
    // Nobody loaded next — off the agenda entirely, the last one on it, or a
    // next speaker still waiting for a role. Clear the field rather than leaving
    // the speaker who just finished sitting there, which reads as though nothing
    // happened. On the stage this is all the organizer sees, so a stale name is
    // the whole display being wrong. finishCurrentSpeech has already cleared the
    // shared speaker's name, which is what the field reads after a tab switch.
    setSpeakerName('');
  };

  /**
   * Strip everything the app has put on the organizer's video — the timer card
   * and any virtual background of ours — and leave the camera as Zoom found it.
   *
   * The escape hatch for the state nobody can talk their way out of: a color
   * stuck on your tile, usually because a previous session ended without
   * unwinding, or because a removal was refused. Always available, whatever the
   * mode.
   *
   * A one-shot affair. Any preview swatch is dropped, and the overlay effect is
   * told to sit out the render this causes, so the color it would otherwise push
   * straight back does not undo the clear. It stays off until the next thing that
   * legitimately wants a color on the tile — starting a speech, a status change,
   * a mode switch. Notably it does not touch the display preference: pressing
   * clear is a one-time act, not a decision to reveal after every speech.
   *
   * Shared with RESET, which owes the organizer the same thing: the two must not
   * disagree about what taking the timer off the video means, or about what to
   * say when Zoom will not do it.
   *
   * @param {{announceSuccess?: boolean, trigger?: 'reset'|'clear'}} [options] -
   *   announceSuccess false keeps quiet when it worked, for a caller whose own
   *   effect is already visible. trigger is which button asked, for the timing
   *   the overlay layer reports (card_reset_applied).
   */
  const clearTimerFromVideo = async ({ announceSuccess = true, trigger = 'clear' } = {}) => {
    setIsClearingVideo(true);
    setPreviewColor(null);
    setClearGeneration((n) => n + 1);
    try {
      addDebugLog('Clearing all filters and backgrounds', 'info');
      const { ok, declined, unanswered, ungranted, lostBackground } = await clearVideoPipelines({ trigger });
      if (!sdkStatus?.available) {
        // Outside Zoom every SDK call is a no-op, so there is nothing to report.
      } else if (ungranted?.length) {
        // No retry will ever work: this Zoom client never granted the removal
        // API, so the only way out is Zoom's own panel. Saying "check your
        // settings" for this used to read as "you configured something wrong".
        showToast(
          `This Zoom client won't let the app remove your ${ungranted.join(' or ')}. Clear it from Zoom's Background & Effects panel.`,
          'error',
          8000
        );
      } else if (declined) {
        showToast('Zoom needs your confirmation to remove the background — nothing was changed.', 'info', 5000);
      } else if (unanswered) {
        // The SDK stops waiting after 10 s, but Zoom's prompt stays open and
        // still works.
        showToast('Zoom is still waiting for your answer. Choose Allow in its prompt to clear your video.', 'info', 6000);
      } else if (!ok) {
        showToast('Zoom would not clear your video. Check Zoom\'s own background and filter settings.', 'error', 6000);
      } else if (lostBackground) {
        // The app does put a saved background back, via getVirtualBackgroundData.
        // This is the narrower case left over: the client refused those pixels,
        // or no longer knows the id. Say so rather than leaving them to notice
        // their own image is gone. Said even when the caller wanted silence:
        // losing your own background is not a success.
        showToast('Cleared the timer. Zoom wouldn\'t give your own background back — pick it again in Background & Effects.', 'info', 7000);
      } else if (announceSuccess) {
        showToast('Cleared the timer from your video.', 'success');
      }
    } finally {
      setIsClearingVideo(false);
    }
  };

  /** The eraser button. Tracked separately from the resets that clear as well. */
  const handleClearVideo = async () => {
    await clearTimerFromVideo();
    (window.requestIdleCallback || setTimeout)(() => trackEvent('video_cleared', {
      overlay_mode: overlayMode,
      current_timer_status: currentStatus,
    }));
  };

  /**
   * The card to carry into a new mode, read once the old one is down. Zoom's
   * removal prompt can stand open for as long as the organizer likes, so nothing
   * from the render that made the switch can be trusted here.
   *
   * Only if something should be showing: mid-speech, or while a preview swatch
   * is held up. Carrying it unconditionally is what used to paint an idle
   * organizer blue on arrival. And nothing right after the eraser or RESET,
   * which a card brought up now would undo.
   */
  const cardDueNow = () => {
    const { speechActive: inSpeech, status } = readTimerNow();
    const swatch = heldSwatchRef.current;
    if (videoClearedRef.current || !(inSpeech || swatch || !loadRevealFaceWhenIdle())) return null;
    return getBackgroundUrl(swatch || status);
  };

  // Switching modes can no longer be refused: opening the stage asks the client
  // for nothing, so there is no failure to roll back from. Sharing and popping
  // out can still be refused, and they say so at the point they are pressed.
  const handleModeSwitch = async (newMode) => {
    if (newMode === overlayMode) return;
    setOverlayModeLocal(newMode);
    saveOverlayMode(newMode);
    // A mode switch is a new ask for the color, whatever was cleared before it.
    videoClearedRef.current = false;
    await setOverlayMode(newMode, cardDueNow);
    // Leaving the stage stops its share and docks its window; reflect that.
    if (newMode !== OVERLAY_MODE_STAGE) {
      setIsSharing(false);
      setIsPoppedOut(false);
    }
    (window.requestIdleCallback || setTimeout)(() => trackEvent('overlay_mode_switched', { new_mode: newMode }));
  };

  /**
   * Share the stage into the meeting, or stop. The one control here the whole
   * meeting can see, so it is always a deliberate press — never a consequence of
   * choosing a mode, and never restored from a saved preference.
   */
  const handleToggleShare = async () => {
    const next = !isSharing;
    setIsSharing(next);
    const accepted = await setAppShare(next);
    if (!accepted && sdkStatus?.available) {
      setIsSharing(isAppShareActive());
      showToast(
        next
          ? 'Zoom would not start the share. Someone else may be sharing already.'
          : 'Zoom would not stop the share. Try the Stop Share button in Zoom.',
        'error',
        6000
      );
      return;
    }
    (window.requestIdleCallback || setTimeout)(() => trackEvent('stage_share_toggled', { sharing: next }));
  };

  /**
   * Undock the stage into its own window, or merge it back. Local to the
   * organizer's machine either way: the meeting sees no difference.
   */
  const handleTogglePopout = async () => {
    const next = !isPoppedOut;
    setIsPoppedOut(next);
    const accepted = await setAppPopout(next);
    if (!accepted && sdkStatus?.available) {
      setIsPoppedOut(isAppPoppedOut());
      showToast('This Zoom client cannot open the timer in its own window.', 'error');
      return;
    }
    (window.requestIdleCallback || setTimeout)(() => trackEvent('stage_popout_toggled', { poppedOut: next }));
  };

  const handleToggleRevealFaceWhenIdle = () => {
    const reveal = !revealFaceWhenIdle;
    setRevealFaceWhenIdle(reveal);
    saveRevealFaceWhenIdle(reveal);
    (window.requestIdleCallback || setTimeout)(() => trackEvent('reveal_face_when_idle_toggled', { reveal }));
  };

  const handleToggleStageClock = () => {
    const hidden = !stageClockHidden;
    setStageClockHidden(hidden);
    saveStageClockHidden(hidden);
    (window.requestIdleCallback || setTimeout)(() => trackEvent('stage_clock_toggled', { hidden }));
  };

  const handleTurnVideoOn = async () => {
    setIsEnablingVideo(true);
    try {
      await setVideoState(true);
      // Wait a moment for the state to update
      await new Promise(resolve => setTimeout(resolve, 500));
      // Re-check video state
      const isVideoOn = await getVideoState();
      setVideoStateLocal(isVideoOn);
      if (!isVideoOn) {
        showToast('Failed to turn video on. Please turn on video manually in Zoom.', 'error');
      }
    } catch (error) {
      console.error('Failed to turn video on:', error);
      showToast('Failed to turn video on. Please turn on video manually in Zoom.', 'error');
    } finally {
      setIsEnablingVideo(false);
    }
  };

  // The add panel starts on the role on the clock, not on a staged one (AC-7),
  // and not on a break: whoever is added next is a speaker.
  const timedRole = currentSpeaker?.role || selectedRole;
  const addPanelRole = timedRole === BREAK_ROLE ? defaultRole : timedRole;

  /**
   * What the speaker controls of both looks draw from (the SpeakerEntry bundle in
   * packages/ui/SpeakerEntry.jsx): the words for the state the timer is in, and
   * the actions behind them. The panel, the stage and design B's popover take
   * the same bundle, so none of them decides what a tap or Enter does on its own.
   */
  const speakerEntry = {
    labelsFor: (add = {}) => actionLabels({
      agenda,
      loadedRowId: loadedRow?.id ?? null,
      releasedRowId,
      name: speakerName,
      role: selectedRole,
      addName: add.name,
      addRole: add.role,
      enterAction: speakerEnterAction,
      insertPosition: speakerInsertPosition,
      speechActive,
      waitingIds: waitingSpeakerIds,
    }),
    roleOptions,
    clockRole: addPanelRole,
    insertPosition: speakerInsertPosition,
    enterAction: speakerEnterAction,
    onCommit: handleCommitSpeakerName,
    onUpdate: handleUpdate,
    onUndo: handleUndo,
    onAddSpeaker: handleAddSpeaker,
    onSwitchToQuickTiming: handleSwitchToQuickTiming,
    onBackToAgenda: handleBackToAgenda,
    onSaveToAgenda: handleSaveToAgenda,
    onInsertPositionChange: handleSpeakerInsertPositionChange,
    onEnterActionChange: handleSpeakerEnterActionChange,
  };

  return {
    speakerEntry,
    isRunning,
    elapsedTime,
    currentStatus,
    currentSpeaker,
    roleOptions,
    agenda,
    activeSpeakerId,
    releasedRowId,
    speechActive,
    speakerInsertPosition,
    speakerEnterAction,
    speakerName,
    selectedRole,
    roleOnClock,
    customRules,
    breakSeconds,
    timeInputMode,
    showEditRulesModal,
    setShowEditRulesModal,
    showCardImagesModal,
    setShowCardImagesModal,
    showSoundsModal,
    setShowSoundsModal,
    soundsLockReason,
    cardImagesGeneration,
    setCardImagesGeneration,
    videoState,
    isClearingVideo,
    isSharing,
    isPoppedOut,
    isEnablingVideo,
    previewColor,
    stageClockHidden,
    revealFaceWhenIdle,
    overlayMode,
    readoutPosition,
    readoutVisible,
    readoutAtSmallest: readoutScale <= OVERLAY_TIME_SCALE_MIN,
    readoutAtLargest: readoutScale >= OVERLAY_TIME_SCALE_MAX,
    clubKit,
    badgePlacement,
    badgeOnCards,
    pollWinners,
    handleBadgePlacementChange,
    handleAdjustBadgeScale,
    handleToggleBadgeVisible,
    handleResetBadgePlacement,
    handleReadoutPositionChange,
    handleAdjustReadoutScale,
    handleToggleReadoutVisible,
    wantsColorNow,
    desiredStatus,
    debugPanelExpanded,
    sdkStatus,
    lastError,
    debugLogs,
    setDebugLogs,
    canPopout,
    sdkHealthy,
    toggleDebugPanel,
    handleSpeakerChange,
    handleSelectSuggestion,
    handleAddSpeaker,
    handleSelectAgendaSpeaker,
    handleUpdate,
    handleUndo,
    handleCommitSpeakerName,
    handleSwitchToQuickTiming,
    handleBackToAgenda,
    handleSaveToAgenda,
    handleSpeakerInsertPositionChange,
    handleSpeakerEnterActionChange,
    handleRoleChange,
    handleCustomRuleChange,
    roleExplanation,
    breakExplanation,
    handlePreviewColor,
    handleBreakDurationChange,
    handleStart,
    handleContinue,
    handleStop,
    handleReset,
    resetTooltip,
    handleFinish,
    handleClearVideo,
    handleModeSwitch,
    handleToggleShare,
    handleTogglePopout,
    handleToggleRevealFaceWhenIdle,
    handleToggleStageClock,
    handleTurnVideoOn,
  };
}
