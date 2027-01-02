import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { DEFAULT_ROLE_RULES, getDefaultGraceAfterRed, BREAK_ROLE, DEFAULT_BREAK_SECONDS, deriveBreakRules, timingFor, withRoleRules, keepsTiming, timesInOrder, TYPING_PAUSE_MS, agendaItemNeedsRole, readAgendaText, readAgendaLines } from '@toastmaster-timer/shared';
import { calculateStatus, formatTime, getDisplaySeconds } from '@toastmaster-timer/shared';
import { saveAgenda, loadAgenda, saveReports, loadReports, saveRoleRules, saveRoleOrder, saveHiddenBuiltinRoles, clearAgenda, clearReports, loadRevealFaceWhenIdle, saveTimerSession, loadTimerSession, clearTimerSession } from '@toastmaster-timer/shared';
import { applyOverlay, removeOverlay, getBackgroundUrl, isOverlayActive, getOverlayMode, isVideoOverlayMode, setOverlayTimeLabel, OVERLAY_MODE_CARD } from '../utils/zoomSdk';
import { insertAfter } from '@toastmaster-timer/shared';
import { recordSpeechFinished } from '@toastmaster-timer/shared';
import { recordSpeech } from '@toastmaster-timer/shared';
import { getSessionToken } from '../utils/zoomIdentity';
import { resolveActiveRules, resolveActiveHiddenBuiltins, resolveActiveRoleOrder } from '@toastmaster-timer/shared';
import { useToast } from './ToastContext';
import { isNewLookDrawn } from '../hooks/useNewLook';
import { trackEvent } from '../utils/posthog';
import { startHeartbeat } from '../utils/heartbeat';

// ---------------------------------------------------------------------------
// TimerTickContext — high-frequency: elapsedTime, currentStatus, isRunning
// ---------------------------------------------------------------------------
const TimerTickContext = createContext(null);

export function useTimerTick() {
  const context = useContext(TimerTickContext);
  if (!context) {
    throw new Error('useTimerTick must be used within TimerProvider');
  }
  return context;
}

// ---------------------------------------------------------------------------
// TimerContext — stable: agenda, reports, roleRules, actions, etc.
// ---------------------------------------------------------------------------
const TimerContext = createContext(null);

export function useTimer() {
  const context = useContext(TimerContext);
  if (!context) {
    throw new Error('useTimer must be used within TimerProvider');
  }
  return context;
}

/**
 * A saved speech older than this is a leftover from an earlier meeting, not a
 * speech in progress. Zoom kills the webview the moment the app is closed, so a
 * genuine interruption is measured in seconds; an hour covers any meeting-length
 * pause without letting yesterday's forgotten timer boot the app straight into
 * a red card.
 */
export const TIMER_SESSION_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Elapsed seconds rounded DOWN to the tenth, the grain the timer runs on.
 *
 * Down, never to nearest: thresholds are whole seconds, and rounding to nearest
 * turned 59.95 s into 60.0 — the card changed up to 50 ms before its threshold.
 * The epsilon only absorbs float noise in the sum (4.1 + 0.2 is 4.2999…), which
 * would otherwise cost a whole tenth; Date.now() is whole milliseconds, so it
 * can never pull a value that is genuinely short of a tenth up to it.
 *
 * @param {number} seconds
 * @returns {number}
 */
function floorToTenth(seconds) {
  return Math.floor(seconds * 10 + 1e-6) / 10;
}

/**
 * Turn the saved session, if any, into the state the timer boots with.
 *
 * @param {Array} agenda - Already-loaded agenda, so a saved link to an item
 *   that has since been removed does not come back as a dangling id.
 * @param {number} now
 * @returns {{speaker: Object, activeSpeakerId: (string|null), running: boolean,
 *   elapsed: number, status: string}|null}
 */
export function restoreTimerSession(agenda, now = Date.now()) {
  const saved = loadTimerSession();
  if (!saved) return null;
  if (now - saved.savedAt > TIMER_SESSION_MAX_AGE_MS || saved.savedAt > now) return null;
  const raw = saved.running ? saved.baseElapsed + (now - saved.startedAt) / 1000 : saved.baseElapsed;
  if (!Number.isFinite(raw) || raw < 0) return null;
  // Same tenth-of-a-second grain as the tick, so the first frame after restore
  // is a plain continuation rather than a jump. Rounded down for the same
  // reason as the tick: the card must never change before its threshold.
  const elapsed = floorToTenth(raw);
  // A paused speech that never accumulated time is indistinguishable from idle.
  if (!saved.running && elapsed === 0) return null;
  const activeSpeakerId =
    saved.activeSpeakerId && agenda.some((item) => item.id === saved.activeSpeakerId) ? saved.activeSpeakerId : null;
  return {
    speaker: saved.speaker,
    activeSpeakerId,
    running: saved.running,
    elapsed,
    status: calculateStatus(elapsed, saved.speaker.rules),
  };
}

// ---------------------------------------------------------------------------
// TimerProvider — wraps both contexts
// ---------------------------------------------------------------------------
export function TimerProvider({ children }) {
  const { showToast } = useToast();

  // --- lazy localStorage initializers (1f) ---
  const [agenda, setAgenda] = useState(() => {
    const saved = loadAgenda();
    return saved && saved.length > 0 ? saved : [];
  });

  // The speech this webview was torn down in the middle of, if any. Read once:
  // Zoom kills the webview when the app is closed, and this is how the clock
  // survives that. Held in state rather than a ref so StrictMode's second
  // initializer pass sees the same answer as the first.
  const [restoredSession] = useState(() => restoreTimerSession(agenda));

  // --- tick state (high-frequency) ---
  const [isRunning, setIsRunning] = useState(restoredSession?.running ?? false);
  const [elapsedTime, setElapsedTime] = useState(restoredSession?.elapsed ?? 0);
  const [currentStatus, setCurrentStatus] = useState(restoredSession?.status ?? 'blue');

  // --- stable state ---
  // Seeded directly rather than through setCurrentSpeaker, which resets the
  // timer as a side effect — the one thing a restore must not do.
  const [currentSpeaker, setCurrentSpeaker] = useState(restoredSession?.speaker ?? null);
  const [activeSpeakerId, setActiveSpeakerId] = useState(restoredSession?.activeSpeakerId ?? null);
  // Two things the speaker controls of both looks keep here rather than in the
  // Timer tab, which unmounts on every tab switch (#168): the row let go of for
  // a quick timing ("Back to agenda", and where a speaker added meanwhile goes),
  // and an edit of the loaded row not yet saved with Update. A ref for the
  // draft: it is read once when the tab mounts, so a keystroke need not
  // re-render everything that reads the timer.
  const [releasedRowId, setReleasedRowId] = useState(null);
  // Speakers added without going on the timer (a speech was in progress): they
  // wait on the agenda in the order added, so the next one goes behind them
  // (afterQueue), not in front.
  const [waitingSpeakerIds, setWaitingSpeakerIds] = useState([]);
  // The times set by hand on the Timer tab for Custom, null while there are none.
  // They go on for the next speech and for a speaker added there until another role
  // or an agenda row with other times is picked. A row's own never get here (#379).
  const [timesByHand, setTimesByHand] = useState(null);
  // Custom's times typed during a Custom speech, null while there are none: in the
  // fields already, but not on the clock until the typing pauses, so that no
  // half-typed time changes a colour. Times out of order stay here until they are
  // in order; the speech keeps those it has (#384).
  const [typedTimes, setTypedTimes] = useState(null);
  const speakerDraftRef = useRef(null);
  const rememberSpeakerDraft = useCallback((draft) => { speakerDraftRef.current = draft; }, []);
  const recallSpeakerDraft = useCallback(() => speakerDraftRef.current, []);
  // Back on the agenda, so there is nothing to go back to.
  useEffect(() => {
    if (activeSpeakerId) setReleasedRowId(null);
  }, [activeSpeakerId]);

  const [reports, setReports] = useState(() => {
    const saved = loadReports();
    return saved && saved.length > 0 ? saved : [];
  });

  // The three seeds below come from the club's published list when this device
  // is running it, and from the device's own keys otherwise. That decision
  // lives entirely in clubPresets.js; everything downstream — roleOptions, the
  // rules editor, the speaker picker — is unchanged either way.
  const [hiddenBuiltinRoles, setHiddenBuiltinRoles] = useState(() => resolveActiveHiddenBuiltins());

  const [roleRules, setRoleRules] = useState(() => {
    const merged = resolveActiveRules();
    // An interim build briefly shipped the break role under the name 'Break';
    // drop any saved copy so it does not linger as a stray custom role.
    delete merged['Break'];
    // After the saved rules on purpose: Break's thresholds are derived from
    // the length picked on the Live tab, never edited number by number, so a
    // stale copy that leaked into saved rules must not shadow the derivation.
    merged[BREAK_ROLE] = deriveBreakRules(DEFAULT_BREAK_SECONDS);
    return merged;
  });

  // The typed times as the speech will carry them, null while they are out of order.
  const typedTiming = useMemo(
    () => (typedTimes && timesInOrder(typedTimes) ? timingFor({ role: 'Custom', rules: typedTimes }, roleRules) : null),
    [typedTimes, roleRules],
  );

  const [customRoleOrder, setCustomRoleOrder] = useState(() => resolveActiveRoleOrder());

  // --- refs ---
  const rafRef = useRef(null);
  const previousStatusRef = useRef(restoredSession?.status ?? 'blue');
  const startTimestampRef = useRef(0);
  const baseElapsedRef = useRef(restoredSession?.elapsed ?? 0);
  const liveElapsedRef = useRef(restoredSession?.elapsed ?? 0);
  // Whether a session is written down right now, so the idle path skips a
  // removal that has nothing to remove — resetTimer runs on every speaker and
  // role change, which is far too often to touch storage for no reason.
  const sessionPersistedRef = useRef(Boolean(restoredSession));
  // Keep a ref to currentSpeaker so the rAF callback always sees the latest value
  const currentSpeakerRef = useRef(currentSpeaker);
  useEffect(() => { currentSpeakerRef.current = currentSpeaker; }, [currentSpeaker]);
  const isRunningRef = useRef(isRunning);
  useEffect(() => { isRunningRef.current = isRunning; }, [isRunning]);

  /**
   * The timer as it stands now rather than at the caller's last render: whether
   * a speech is under way (a pause counts) and its color. For work that waited
   * on Zoom, and may have outlived the Timer tab, which unmounts on a tab switch.
   */
  const readTimerNow = useCallback(() => ({
    speechActive: isRunningRef.current || liveElapsedRef.current > 0,
    status: previousStatusRef.current,
  }), []);

  // --- memoized roleOptions (1e) ---
  const roleOptions = useMemo(() => {
    const BUILT_IN_ORDER = Object.keys(DEFAULT_ROLE_RULES);
    const visibleBuiltins = BUILT_IN_ORDER.filter((r) => !hiddenBuiltinRoles.includes(r));
    const customOrder = customRoleOrder.filter((r) => roleRules[r]);
    const otherCustom = Object.keys(roleRules).filter(
      (r) => !(r in DEFAULT_ROLE_RULES) && !customOrder.includes(r)
    );
    return [...visibleBuiltins, ...customOrder, ...otherCustom];
  }, [hiddenBuiltinRoles, customRoleOrder, roleRules]);

  // The custom roles the dropdown offers, in Edit Rules order.
  const customRoleNames = useMemo(
    () => roleOptions.filter((r) => !(r in DEFAULT_ROLE_RULES) && r !== BREAK_ROLE),
    [roleOptions]
  );

  // --- save effects ---
  useEffect(() => { if (agenda.length > 0) saveAgenda(agenda); }, [agenda]);
  useEffect(() => { if (reports.length > 0) saveReports(reports); }, [reports]);

  // --- the running timer (1d): on every frame, and on a heartbeat for when Zoom
  // covers the app and there are no frames ---
  useEffect(() => {
    if (!isRunning) return;

    startTimestampRef.current = Date.now();

    let lastRoundedElapsed = Math.round(elapsedTime * 10) / 10;

    function update() {
      const newElapsed = baseElapsedRef.current + (Date.now() - startTimestampRef.current) / 1000;
      const rounded = floorToTenth(newElapsed);

      if (rounded !== lastRoundedElapsed) {
        lastRoundedElapsed = rounded;
        setElapsedTime(rounded);
        liveElapsedRef.current = rounded;

        const speaker = currentSpeakerRef.current;

        // Zoom-specific: once a second, repaint the readout participants see
        // on the card — counting up for a speech, down for a break. The SDK
        // ignores this in every mode that does not render a card frame, and
        // coalesces pushes a slow client cannot keep up with.
        setOverlayTimeLabel(formatTime(getDisplaySeconds(rounded, speaker?.rules)));

        // --- batch status update (1c) ---
        if (speaker && speaker.rules) {
          const newStatus = calculateStatus(rounded, speaker.rules);
          if (newStatus !== previousStatusRef.current) {
            setCurrentStatus(newStatus);
            // Zoom-specific: apply overlay on status change. Tagged as a
            // threshold so the overlay layer reports how long the card took to
            // reach the video; only this call site knows the raw elapsed time
            // the change was noticed at, and so how late the tick was.
            const threshold = speaker.rules[newStatus];
            applyOverlay(getBackgroundUrl(newStatus), {
              trigger: 'threshold',
              status: newStatus,
              detectLagMs: typeof threshold === 'number' ? (newElapsed - threshold) * 1000 : null,
              detectedAt: Date.now(),
            });
            previousStatusRef.current = newStatus;
          }
        }
      }
    }

    function tick() {
      update();
      rafRef.current = requestAnimationFrame(tick);
    }

    rafRef.current = requestAnimationFrame(tick);
    const stopHeartbeat = startHeartbeat(update);

    return () => {
      stopHeartbeat();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning]);

  // --- persist the in-progress speech ---
  // After the tick effect on purpose: effects run in declaration order, so on a
  // start (or a restored boot) startTimestampRef already holds the wall-clock
  // moment the running stretch began by the time this reads it. Keyed on the
  // transitions rather than the tick: elapsed is derived from the timestamps,
  // so nothing needs writing ten times a second. A plain RESET changes none of
  // these — it is the one caller that clears storage itself.
  useEffect(() => {
    const active = isRunning || liveElapsedRef.current > 0;
    if (!active || !currentSpeaker?.rules) {
      if (sessionPersistedRef.current) {
        clearTimerSession();
        sessionPersistedRef.current = false;
      }
      return;
    }
    saveTimerSession({
      // With the times typed a moment ago: a panel closed now comes back with them.
      speaker: { ...currentSpeaker, ...typedTiming },
      activeSpeakerId,
      running: isRunning,
      baseElapsed: isRunning ? baseElapsedRef.current : liveElapsedRef.current,
      startedAt: isRunning ? startTimestampRef.current : null,
      savedAt: Date.now(),
    });
    sessionPersistedRef.current = true;
  }, [isRunning, currentSpeaker, typedTiming, activeSpeakerId]);

  // --- pick the card back up after a restore ---
  // A fresh webview has pushed nothing, whatever the tile is still showing from
  // before it was torn down: the readout there is frozen at the moment of the
  // close, and the color may be a threshold behind. Only ever runs with a
  // restored session, so a normal boot pushes nothing here — exactly as before.
  // applyOverlay waits for the SDK handshake itself, and skips the push in the
  // stage modes, which render the color in-app.
  // Announced once: StrictMode replays mount effects in development, and the
  // ref survives that replay where the effect closure does not.
  const restoreAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!restoredSession || restoreAnnouncedRef.current) return;
    restoreAnnouncedRef.current = true;
    setOverlayTimeLabel(formatTime(getDisplaySeconds(restoredSession.elapsed, restoredSession.speaker.rules)));
    applyOverlay(getBackgroundUrl(restoredSession.status));
    showToast(restoredSession.running ? 'Timer resumed from where it was' : 'Paused timer restored', 'info');
    trackEvent('timer_session_restored', {
      running: restoredSession.running,
      elapsed_time: restoredSession.elapsed,
      role: restoredSession.speaker.role,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- actions ---
  const startTimer = useCallback(() => {
    if (!currentSpeakerRef.current || !currentSpeakerRef.current.rules) {
      showToast('Please set timing rules first', 'warning');
      return;
    }
    // baseElapsedRef is already set to current elapsed (from stopTimer or initial 0)
    const initialStatus = calculateStatus(baseElapsedRef.current, currentSpeakerRef.current.rules);
    // Before the push, so the first frame already carries the readout — the
    // full break length for a countdown, the elapsed time for a speech.
    setOverlayTimeLabel(formatTime(getDisplaySeconds(baseElapsedRef.current, currentSpeakerRef.current.rules)));
    applyOverlay(getBackgroundUrl(initialStatus));
    previousStatusRef.current = initialStatus;
    setIsRunning(true);
  }, [showToast]);

  const stopTimer = useCallback(() => {
    baseElapsedRef.current = liveElapsedRef.current;
    setIsRunning(false);
  }, []);

  /**
   * @param {{skipVideo?: boolean, trigger?: 'finish'}} [options] - skipVideo
   *   leaves the pipelines completely alone because the caller is clearing them
   *   itself. Pressing RESET strips the tile outright rather than following the
   *   reveal-when-idle preference, and two removals in flight at once — one
   *   queued here, one bypassing the queue — is a confirmation dialog for a
   *   background that has already gone. trigger says a button ended the speech,
   *   so the overlay layer times how long the video took to go idle
   *   (card_reset_applied); a speaker or role change passes none.
   */
  const resetTimer = useCallback((options) => {
    setIsRunning(false);
    baseElapsedRef.current = 0;
    liveElapsedRef.current = 0;
    setElapsedTime(0);
    setCurrentStatus('blue');
    previousStatusRef.current = 'blue';
    setTypedTimes(null);
    // Explicitly, because a paused speech being reset changes none of the state
    // the persistence effect watches: isRunning was already false.
    if (sessionPersistedRef.current) {
      clearTimerSession();
      sessionPersistedRef.current = false;
    }
    // Before any overlay call below: the speech is over, so nothing pushed
    // from here on may carry its readout. Clearing never re-pushes on its own.
    setOverlayTimeLabel(null);
    if (options?.skipVideo) return;
    // Stage modes are skipped entirely: removeOverlay there would stop the share
    // or dock the timer window.
    //
    // Everything here is gated on something actually being applied, because
    // resetTimer also runs on every speaker and role change. Without that, camera
    // mode would raise its removal confirmation dialog each time a speaker was
    // picked.
    const mode = getOverlayMode();
    if (!isVideoOverlayMode(mode)) return;

    if (!loadRevealFaceWhenIdle()) {
      // Opted out, so the color stays up and simply returns to blue — but only
      // if something is already showing, since pushing an overlay nothing is
      // displaying costs a multi-MB bridge transfer for no visible effect.
      if (isOverlayActive()) {
        if (options?.trigger) applyOverlay(getBackgroundUrl('blue'), { trigger: options.trigger });
        else applyOverlay(getBackgroundUrl('blue'));
      }
      return;
    }

    // A finished speech hands the organizer their video back — whichever pipeline
    // is holding the card, since to the organizer there is no difference between
    // the two. Gated on something of ours actually being up:
    // resetTimer also runs on every speaker and role change, and a removal aimed
    // at an empty pipeline costs a confirmation dialog in camera mode and reaches
    // into the user's own Video Filters setting in card mode.
    if (isOverlayActive()) {
      if (options?.trigger) removeOverlay({ trigger: options.trigger });
      else removeOverlay();
    }
  }, []);

  // Lightweight name-only update (no timer reset, no overlay call)
  const updateSpeakerName = useCallback((name) => {
    setCurrentSpeaker(prev => prev ? { ...prev, name } : null);
  }, []);

  /**
   * Let go of whoever was up, once FINISH or RESET has ended their speech:
   * no name, no agenda row, and the role's current rules.
   *
   * Here and not only in the timer tab's field. The tab unmounts on a tab
   * switch and seeds its field from this speaker when it comes back: a name
   * left here put the speaker back on the card, and the next START timed them
   * again under their name (a second report row). The agenda link goes with
   * the name, or that START would be reported with no name and still tick
   * their row off and load the next one. The role stays, as the field always
   * kept it, so a run of Table Topics needs no re-pick. The rules are looked
   * up here because a rules edit made while the speech was paused was skipped
   * by the idle effect below, and a RESET from that pause changes nothing it
   * watches. Custom keeps only the times set by hand on the Timer tab: those of
   * an agenda row were that speaker's own.
   */
  const releaseSpeaker = useCallback(() => {
    setActiveSpeakerId(null);
    setCurrentSpeaker((prev) => prev && {
      ...withRoleRules(prev, roleRules),
      name: '',
      ...(prev.role === 'Custom' && timingFor({ role: 'Custom', rules: timesByHand }, roleRules)),
    });
  }, [roleRules, timesByHand]);

  /**
   * Detach the timer from the agenda without touching the agenda itself.
   *
   * For sessions that interrupt the running order rather than advance it — an
   * ad-hoc break called while a speaker was loaded. Without this, finishing
   * the break would mark that speaker's agenda item completed and advance past
   * them, consuming a slot nobody spoke in.
   */
  const clearActiveSpeaker = useCallback(() => {
    setActiveSpeakerId(null);
  }, []);

  const setCurrentSpeakerAction = useCallback((speaker) => {
    if (!speaker) {
      setCurrentSpeaker(null);
      resetTimer();
      return;
    }
    setCurrentSpeaker({ ...speaker, ...timingFor(speaker, roleRules) });
    resetTimer();
  }, [roleRules, resetTimer]);

  /**
   * @param {Object} speaker
   * @param {{activate?: boolean, insertAfter?: string|null}} [options] - activate
   *   makes the new item the speaker the timer is on. It belongs here rather than
   *   in a follow-up loadSpeakerFromAgenda call: that reads the agenda from the
   *   render it was created in, which cannot contain an item added moments
   *   earlier in the same tick, so it silently did nothing. The speaker was then
   *   on the agenda but not active — finishing could not advance to the next one,
   *   and editing the name added a second copy instead of correcting the first.
   *   insertAfter is an agenda id to put the new item right after (#168: a
   *   speaker picked on the spot speaks next). Without it the item is appended,
   *   which is what the Agenda tab's form and the imports rely on.
   */
  const addToAgenda = useCallback((speaker, { activate = false, insertAfter: afterId = null } = {}) => {
    const id = Date.now().toString();
    const timing = timingFor(speaker, roleRules);
    setAgenda(prev => insertAfter(prev, afterId, { id, name: speaker.name, role: speaker.role, ...timing, completed: false }));
    if (!activate && afterId) setWaitingSpeakerIds(prev => [...prev, id]);
    if (activate) {
      if (!speaker.rules) setTimesByHand(null);
      setCurrentSpeakerAction({ name: speaker.name, role: speaker.role, rules: timing.rules });
      setActiveSpeakerId(id);
    }
    trackEvent('speaker_added', { role: speaker.role });
    return id;
  }, [roleRules, setCurrentSpeakerAction]);

  const removeFromAgenda = useCallback((id) => {
    const itemToRemove = agenda.find(item => item.id === id);
    setAgenda(prev => prev.filter(item => item.id !== id));
    if (activeSpeakerId === id) setActiveSpeakerId(null);
    if (itemToRemove) trackEvent('speaker_removed', { role: itemToRemove.role });
  }, [activeSpeakerId, agenda]);

  const reorderAgenda = useCallback((newOrder) => setAgenda(newOrder), []);

  /**
   * Rename an agenda speaker in place, keeping their position and role.
   * The current speaker follows along when it is the one being renamed, so a
   * correction made while they are up does not have to be made twice.
   * @param {string} id - Agenda item id
   * @param {string} name - Corrected name
   */
  const renameAgendaSpeaker = useCallback((id, name) => {
    setAgenda(prev => prev.map(item => (item.id === id ? { ...item, name } : item)));
    setCurrentSpeaker(prev => (prev && activeSpeakerId === id ? { ...prev, name } : prev));
  }, [activeSpeakerId]);

  // Edit a speaker in place so their position in the agenda is preserved
  const updateAgendaItem = useCallback((id, speaker) => {
    // Only a new name: the speech under way keeps its times, whatever the row's are now.
    if (keepsTiming(agenda.find(item => item.id === id), speaker, roleRules)) {
      renameAgendaSpeaker(id, speaker.name);
      return;
    }
    const timing = timingFor(speaker, roleRules);
    if (activeSpeakerId === id) setTypedTimes(null);
    setAgenda(prev => prev.map(item => (item.id === id ? { ...item, name: speaker.name, role: speaker.role, ...timing } : item)));
    setCurrentSpeaker(prev => (prev && activeSpeakerId === id ? { ...prev, name: speaker.name, role: speaker.role, ...timing } : prev));
  }, [agenda, roleRules, activeSpeakerId, renameAgendaSpeaker]);

  const clearAllAgenda = useCallback(() => {
    const agendaCount = agenda.length;
    setAgenda([]);
    setActiveSpeakerId(null);
    clearAgenda();
    trackEvent('agenda_cleared', { items_count: agendaCount });
  }, [agenda]);

  const markCompleted = useCallback((id) => {
    setAgenda(prev => prev.map(item =>
      item.id === id ? { ...item, completed: true } : item
    ));
  }, []);

  const loadSpeakerFromAgenda = useCallback((id) => {
    const speaker = agenda.find(item => item.id === id);
    if (speaker) {
      // The role's rules as they are now, not the copy the row took when it was
      // added: START looks them up again. Times of the row's own stay its own.
      const { name, role, rules } = withRoleRules(speaker, roleRules);
      setCurrentSpeaker({ name, role, ...timingFor({ role, rules }, roleRules), ...(speaker.rules && { savedTimes: speaker.savedTimes }) });
      resetTimer();
      // The times set by hand go on past a row that was added with them (a run of
      // Custom speakers), not past one with other times or one that follows the saved ones.
      setTimesByHand(prev => (!speaker.savedTimes && keepsTiming(speaker, { role: 'Custom', rules: prev }, roleRules) ? prev : null));
      setActiveSpeakerId(id);
    }
  }, [agenda, roleRules, resetTimer]);

  // Rows read out of an agenda's text, written to the agenda. A row gets a
  // role only when the agenda names one the dropdown offers, by that role's
  // own name. Any other row keeps the role as written, with no rules, and the
  // Agenda tab asks for its role: a guess times the speaker with the wrong
  // colours and nobody notices until the card changes (#91).
  // A row with no role keeps how long the agenda gives its slot, for Create
  // these roles on the Agenda tab (#241).
  const addReadRows = useCallback((rows, extra = {}) => {
    const stamp = Date.now();
    const newItems = rows.map(({ name, role, roleText, slotLength }, index) => ({
      id: `${stamp}-${index}`,
      name,
      role: role ?? roleText,
      ...(role && roleRules[role] && timingFor({ role }, roleRules)),
      ...(!role && slotLength && { slotLength }),
      completed: false,
    }));
    const needsRole = newItems.filter((item) => agendaItemNeedsRole(item, roleOptions)).length;
    setAgenda(prev => [...prev, ...newItems]);
    trackEvent('agenda_imported', {
      import_type: 'bulk',
      items_count: newItems.length,
      custom_role_count: newItems.filter((item) => customRoleNames.includes(item.role)).length,
      needs_role_count: needsRole,
      ...extra,
    });
    return { count: newItems.length, needsRole };
  }, [roleRules, roleOptions, customRoleNames]);

  // Every line as a speaker: for a text the reader can tell no rows of, when
  // the user asks for it added as it is.
  // `aliases`: a role created under another name than the agenda's (#241, see readAgendaText).
  const importBulkSpeakers = useCallback((text, { aliases } = {}) => addReadRows(readAgendaLines(text, roleOptions, { aliases })), [addReadRows, roleOptions]);

  // One paste box, one reader (#111): whatever way the agenda is laid out, the
  // rows the reader finds are the rows that are added, so the count under the
  // box is the count in the toast. A text it cannot tell the rows of adds
  // nothing; the dialog asks what to do with it.
  const importAgendaText = useCallback((text, { aliases } = {}) => {
    const read = readAgendaText(text, roleOptions, { aliases });
    if (!read.ok || read.items.length === 0) return { count: 0, needsRole: 0, leftOut: read.leftOut };
    return { ...addReadRows(read.items, { left_out_count: read.leftOut }), leftOut: read.leftOut };
  }, [roleOptions, addReadRows]);

  // Rows the Worker read (#111): an AI read of a text the reader could not tell
  // the rows of, or an uploaded photo or document. As for a paste, a row gets a role only
  // when it is one the dropdown offers; any other keeps the role as written,
  // with no rules, and the Agenda tab asks for one (#91).
  const importAgendaItems = useCallback((items, { via = 'ai', source = 'paste', provider = null } = {}) => {
    const stamp = Date.now();
    const newItems = (items ?? []).map(({ name, role, roleText, originalShortRole, slotLength }, index) => {
      const listed = roleOptions.includes(role) ? role : null;
      const shortRole = originalShortRole || (listed === 'Short Roles' && roleText && roleText !== listed ? roleText : null);
      // With no role, the row shows the slot as the agenda worded it. Not when
      // that wording happens to be one of the user's roles ("Ice Breaker",
      // "Custom"): the reader was asked and did not give it, and the row would
      // pass for that role with no rules behind it.
      const written = roleText || role || '';
      return {
        id: `${stamp}-${index}`,
        name,
        role: listed ?? (roleOptions.includes(written) ? '' : written),
        ...(listed && roleRules[listed] && timingFor({ role: listed }, roleRules)),
        ...(listed && shortRole && { originalShortRole: shortRole }),
        ...(!listed && slotLength && { slotLength }),
        completed: false,
      };
    });
    const needsRole = newItems.filter((item) => agendaItemNeedsRole(item, roleOptions)).length;
    setAgenda(prev => [...prev, ...newItems]);
    trackEvent('agenda_imported', {
      import_type: via === 'ai' ? 'ai' : 'file',
      source,
      format: via,
      provider,
      items_count: newItems.length,
      custom_role_count: newItems.filter((item) => customRoleNames.includes(item.role)).length,
      needs_role_count: needsRole,
    });
    return { count: newItems.length, needsRole };
  }, [roleRules, roleOptions, customRoleNames]);

  const formatPassedRedComment = useCallback((elapsedSeconds, redThreshold) => {
    if (elapsedSeconds <= redThreshold) return '';
    const overTime = elapsedSeconds - redThreshold;
    const minutes = Math.floor(overTime / 60);
    const seconds = Math.floor(overTime % 60);
    if (minutes > 0) {
      if (seconds > 0) return `Passed red by ${minutes} minute${minutes > 1 ? 's' : ''} ${seconds} second${seconds > 1 ? 's' : ''}`;
      return `Passed red by ${minutes} minute${minutes > 1 ? 's' : ''}`;
    }
    return `Passed red by ${seconds} second${seconds > 1 ? 's' : ''}`;
  }, []);

  const formatBeforeGreenComment = useCallback((elapsedSeconds, greenThreshold) => {
    if (elapsedSeconds >= greenThreshold) return '';
    const underTime = greenThreshold - elapsedSeconds;
    const minutes = Math.floor(underTime / 60);
    const seconds = Math.floor(underTime % 60);
    if (minutes > 0) {
      if (seconds > 0) return `Finished ${minutes} minute${minutes > 1 ? 's' : ''} ${seconds} second${seconds > 1 ? 's' : ''} before green`;
      return `Finished ${minutes} minute${minutes > 1 ? 's' : ''} before green`;
    }
    return `Finished ${seconds} second${seconds > 1 ? 's' : ''} before green`;
  }, []);

  // The record grows an id and a finish time. Both are for the club archive:
  // the id is what makes the upload an append to a key that has never existed,
  // so a retry rewrites the same bytes, and the timestamp is what orders a
  // meeting two laptops timed together. They stay out of SYNCED_KEYS all the
  // same — see the note on `toastmaster_reports` in profileMerge.js.
  const addReport = useCallback((entry) => {
    const record = {
      speechId: (globalThis.crypto?.randomUUID?.() ?? `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`),
      name: entry.name,
      role: entry.role,
      duration: formatTime(entry.duration),
      color: entry.color,
      comments: entry.comments || '',
      disqualified: entry.disqualified === true,
      finishedAt: Date.now(),
    };
    setReports(prev => [...prev, record]);
    return record;
  }, []);

  const clearAllReports = useCallback(() => {
    setReports([]);
    clearReports();
  }, []);

  const finishCurrentSpeech = useCallback(() => {
    if (currentSpeaker && elapsedTime > 0) {
      // Times typed a moment ago count, though the card was still waiting for them.
      const rules = typedTiming?.rules ?? currentSpeaker.rules;
      const color = typedTiming ? calculateStatus(elapsedTime, rules) : currentStatus;
      const grace = rules ? (rules.graceAfterRed ?? getDefaultGraceAfterRed(currentSpeaker.role)) : 30;
      // A break has no disqualification and no under/over commentary: nobody
      // "runs over" a break, the meeting just resumes.
      const disqualified = rules && !rules.countdown ? elapsedTime > rules.red + grace : false;
      let comment = '';
      if (rules && !rules.countdown) {
        if (elapsedTime > rules.red) {
          comment = formatPassedRedComment(elapsedTime, rules.red);
          if (disqualified) comment += ' (Disqualified)';
        } else if (elapsedTime < rules.green) {
          comment = formatBeforeGreenComment(elapsedTime, rules.green);
        }
      }
      const record = addReport({ name: currentSpeaker.name, role: currentSpeaker.role, duration: elapsedTime, color, comments: comment, disqualified });
      // Queued, not awaited: FINISH hands the timer back to the organizer at
      // once, and a club that cannot be reached right now is a retry rather
      // than anything anybody has to see. A device with no club queues nothing.
      recordSpeech(record, { getToken: getSessionToken });
      trackEvent('speech_finished', { role: currentSpeaker.role, duration: elapsedTime, final_status: color });
      // Drives the periodic prompt cadence (see PeriodicPrompts); a speech on
      // design B also counts towards the new look's question.
      recordSpeechFinished({ newLook: isNewLookDrawn() });
      if (activeSpeakerId) markCompleted(activeSpeakerId);
      resetTimer({ trigger: 'finish' });
      // A next agenda speaker loaded right after this replaces it outright.
      releaseSpeaker();
    }
  }, [currentSpeaker, typedTiming, elapsedTime, currentStatus, activeSpeakerId, addReport, markCompleted, resetTimer, releaseSpeaker, formatPassedRedComment, formatBeforeGreenComment]);

  // An idle speaker shows the rules START will use. Their copy of the role's
  // rules was taken when they were picked, and START looks the role up again,
  // so after a Roles & timing rules edit the idle card read the old times right
  // up to the press. Every way the rules change lands here: an edit, an added or
  // removed role, a reset to defaults, a club's list arriving. A speech under
  // way, or paused, keeps the rules it started with.
  useEffect(() => {
    if (isRunning || liveElapsedRef.current > 0) return;
    setCurrentSpeaker((prev) => withRoleRules(prev, roleRules));
  }, [roleRules, isRunning]);

  // The speech under way takes the times typed for it, its clock untouched. Returns
  // the colour they give when it is another one: past a new time, or back before it.
  const takeTypedTimes = useCallback(() => {
    if (!typedTiming) return null;
    setTypedTimes(null);
    setCurrentSpeaker((prev) => ({ ...prev, ...typedTiming }));
    // Here as well: a tick before the next render would put the old colour back.
    currentSpeakerRef.current = { ...currentSpeakerRef.current, ...typedTiming };
    const status = calculateStatus(liveElapsedRef.current, typedTiming.rules);
    if (status === previousStatusRef.current) return null;
    previousStatusRef.current = status;
    setCurrentStatus(status);
    return status;
  }, [typedTiming]);

  useEffect(() => {
    if (!typedTiming) return undefined;
    const pause = setTimeout(() => {
      const status = takeTypedTimes();
      if (status) applyOverlay(getBackgroundUrl(status));
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [typedTiming, takeTypedTimes]);

  const updateRoleRules = useCallback((role, rules) => {
    setRoleRules(prev => {
      const updated = { ...prev, [role]: rules };
      saveRoleRules(updated);
      return updated;
    });
  }, []);

  const addRoleRules = useCallback((role, rules) => {
    setRoleRules(prev => {
      const updated = { ...prev, [role]: rules };
      saveRoleRules(updated);
      return updated;
    });
    // A built-in the user had removed comes back as itself: off the hidden
    // list, or the next load would drop it again (withoutHidden), and in its
    // own place rather than among the custom roles.
    if (role in DEFAULT_ROLE_RULES) {
      setHiddenBuiltinRoles(prev => {
        if (!prev.includes(role)) return prev;
        const next = prev.filter((r) => r !== role);
        saveHiddenBuiltinRoles(next);
        return next;
      });
      setCustomRoleOrder(prev => {
        if (!prev.includes(role)) return prev;
        const next = prev.filter((r) => r !== role);
        saveRoleOrder(next);
        return next;
      });
      return;
    }
    setCustomRoleOrder(prev => {
      if (prev.includes(role)) return prev;
      const next = [...prev, role];
      saveRoleOrder(next);
      return next;
    });
  }, []);

  const removeRoleRules = useCallback((role) => {
    if (role in DEFAULT_ROLE_RULES) {
      setHiddenBuiltinRoles(prev => {
        if (prev.includes(role)) return prev;
        saveHiddenBuiltinRoles([...prev, role]);
        return [...prev, role];
      });
      setRoleRules(prev => {
        const { [role]: _, ...rest } = prev;
        saveRoleRules(rest);
        return rest;
      });
      return;
    }
    setRoleRules(prev => {
      const { [role]: _, ...rest } = prev;
      saveRoleRules(rest);
      return rest;
    });
    setCustomRoleOrder(prev => {
      const next = prev.filter((r) => r !== role);
      saveRoleOrder(next);
      return next;
    });
  }, []);

  const resetAllRoleRulesToDefaults = useCallback(() => {
    setHiddenBuiltinRoles([]);
    saveHiddenBuiltinRoles([]);
    setRoleRules(prev => {
      const customOnly = Object.fromEntries(Object.entries(prev).filter(([r]) => !(r in DEFAULT_ROLE_RULES)));
      const updated = { ...DEFAULT_ROLE_RULES, ...customOnly };
      saveRoleRules(updated);
      return updated;
    });
  }, []);

  /**
   * Re-read whichever timing list is now live.
   *
   * The seeds above run once, at mount. Moving the club/personal switch, or
   * taking a freshly published list, changes the answer they were seeded from,
   * so the editor calls this instead of asking the timer to be reloaded.
   */
  const reloadRoleRules = useCallback(() => {
    setHiddenBuiltinRoles(resolveActiveHiddenBuiltins());
    setCustomRoleOrder(resolveActiveRoleOrder());
    setRoleRules(() => {
      const merged = resolveActiveRules();
      delete merged['Break'];
      merged[BREAK_ROLE] = deriveBreakRules(DEFAULT_BREAK_SECONDS);
      return merged;
    });
  }, []);

  // --- memoized context values (1b) ---
  const tickValue = useMemo(() => ({
    elapsedTime,
    currentStatus,
    isRunning,
  }), [elapsedTime, currentStatus, isRunning]);

  const stableValue = useMemo(() => ({
    currentSpeaker,
    agenda,
    activeSpeakerId,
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
    reports,
    roleRules,
    roleOptions,
    readTimerNow,
    startTimer,
    stopTimer,
    resetTimer,
    setCurrentSpeaker: setCurrentSpeakerAction,
    updateSpeakerName,
    releaseSpeaker,
    clearActiveSpeaker,
    addToAgenda,
    removeFromAgenda,
    reorderAgenda,
    renameAgendaSpeaker,
    updateAgendaItem,
    markCompleted,
    loadSpeakerFromAgenda,
    importBulkSpeakers,
    importAgendaText,
    importAgendaItems,
    clearAllAgenda,
    addReport,
    finishCurrentSpeech,
    clearAllReports,
    updateRoleRules,
    addRoleRules,
    removeRoleRules,
    resetAllRoleRulesToDefaults,
    reloadRoleRules,
  }), [
    currentSpeaker,
    agenda,
    activeSpeakerId,
    releasedRowId,
    waitingSpeakerIds,
    timesByHand,
    typedTimes,
    takeTypedTimes,
    rememberSpeakerDraft,
    recallSpeakerDraft,
    reports,
    roleRules,
    roleOptions,
    readTimerNow,
    startTimer,
    stopTimer,
    resetTimer,
    setCurrentSpeakerAction,
    updateSpeakerName,
    releaseSpeaker,
    clearActiveSpeaker,
    addToAgenda,
    removeFromAgenda,
    reorderAgenda,
    renameAgendaSpeaker,
    updateAgendaItem,
    markCompleted,
    loadSpeakerFromAgenda,
    importBulkSpeakers,
    importAgendaText,
    importAgendaItems,
    clearAllAgenda,
    addReport,
    finishCurrentSpeech,
    clearAllReports,
    updateRoleRules,
    addRoleRules,
    removeRoleRules,
    resetAllRoleRulesToDefaults,
    reloadRoleRules,
  ]);

  return (
    <TimerTickContext.Provider value={tickValue}>
      <TimerContext.Provider value={stableValue}>
        {children}
      </TimerContext.Provider>
    </TimerTickContext.Provider>
  );
}
