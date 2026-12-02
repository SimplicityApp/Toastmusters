import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { DEFAULT_ROLE_RULES, getDefaultGraceAfterRed, BREAK_ROLE, parseSimpleFormatText, agendaItemNeedsRole, matchAgendaFormat } from '@toastmaster-timer/shared';
import { calculateStatus, formatTime } from '@toastmaster-timer/shared';
import { saveAgenda, loadAgenda, saveReports, loadReports, saveRoleRules, saveRoleOrder, saveHiddenBuiltinRoles, clearAgenda, clearReports } from '@toastmaster-timer/shared';
import { parseEasySpeakText, insertAfter } from '@toastmaster-timer/shared';
import { recordSpeechFinished } from '@toastmaster-timer/shared';
import { recordSpeech } from '@toastmaster-timer/shared';
import { resolveActiveRules, resolveActiveHiddenBuiltins, resolveActiveRoleOrder } from '@toastmaster-timer/shared';
import { setPageBackgroundFromStatus } from '../utils/pageBackground';
import { useToast } from './ToastContext';
import { trackEvent } from '../utils/posthog';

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

// ---------------------------------------------------------------------------
// TimerProvider — wraps both contexts
// ---------------------------------------------------------------------------
export function TimerProvider({ children }) {
  const { showToast } = useToast();

  // --- tick state (high-frequency) ---
  const [isRunning, setIsRunning] = useState(false);
  const [elapsedTime, setElapsedTime] = useState(0);
  const [currentStatus, setCurrentStatus] = useState('blue');

  // --- stable state ---
  const [currentSpeaker, setCurrentSpeaker] = useState(null);
  const [activeSpeakerId, setActiveSpeakerId] = useState(null);
  // Two things the Live tab's speaker controls keep here rather than in the
  // tab, which unmounts on every tab switch (#168, as in the Zoom app): the row
  // let go of for a quick timing ("Back to agenda", and where a speaker added
  // meanwhile goes), and an edit of the loaded row not yet saved with Update. A
  // ref for the draft: it is read once when the tab mounts, so a keystroke need
  // not re-render everything that reads the timer.
  const [releasedRowId, setReleasedRowId] = useState(null);
  // Speakers added without going on the timer (a speech was in progress): they
  // wait on the agenda in the order added, so the next one goes behind them
  // (afterQueue), not in front.
  const [waitingSpeakerIds, setWaitingSpeakerIds] = useState([]);
  const speakerDraftRef = useRef(null);
  const rememberSpeakerDraft = useCallback((draft) => { speakerDraftRef.current = draft; }, []);
  const recallSpeakerDraft = useCallback(() => speakerDraftRef.current, []);
  // Back on the agenda, so there is nothing to go back to.
  useEffect(() => {
    if (activeSpeakerId) setReleasedRowId(null);
  }, [activeSpeakerId]);

  // --- lazy localStorage initializers (1f) ---
  const [agenda, setAgenda] = useState(() => {
    const saved = loadAgenda();
    return saved && saved.length > 0 ? saved : [];
  });

  const [reports, setReports] = useState(() => {
    const saved = loadReports();
    return saved && saved.length > 0 ? saved : [];
  });

  // Seeded from the club's published list when this device is running it, and
  // from the device's own keys otherwise. The decision lives in clubPresets.js.
  const [hiddenBuiltinRoles, setHiddenBuiltinRoles] = useState(() => resolveActiveHiddenBuiltins());

  const [roleRules, setRoleRules] = useState(() => resolveActiveRules());

  const [customRoleOrder, setCustomRoleOrder] = useState(() => resolveActiveRoleOrder());

  // --- refs ---
  const rafRef = useRef(null);
  const previousStatusRef = useRef('blue');
  const startTimestampRef = useRef(0);
  const baseElapsedRef = useRef(0);
  const liveElapsedRef = useRef(0);
  // Keep a ref to currentSpeaker so the rAF callback always sees the latest value
  // without being re-registered on every speaker change.
  const currentSpeakerRef = useRef(currentSpeaker);
  useEffect(() => { currentSpeakerRef.current = currentSpeaker; }, [currentSpeaker]);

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

  // --- rAF-based timer (1d) ---
  useEffect(() => {
    if (!isRunning) return;

    startTimestampRef.current = Date.now();

    let lastRoundedElapsed = Math.round(elapsedTime * 10) / 10;

    function tick() {
      const newElapsed = baseElapsedRef.current + (Date.now() - startTimestampRef.current) / 1000;
      const rounded = Math.round(newElapsed * 10) / 10;

      if (rounded !== lastRoundedElapsed) {
        lastRoundedElapsed = rounded;
        setElapsedTime(rounded);
        liveElapsedRef.current = rounded;

        // --- batch status update (1c) ---
        const speaker = currentSpeakerRef.current;
        if (speaker && speaker.rules) {
          const newStatus = calculateStatus(rounded, speaker.rules);
          if (newStatus !== previousStatusRef.current) {
            setCurrentStatus(newStatus);
            setPageBackgroundFromStatus(newStatus);
            previousStatusRef.current = newStatus;
          }
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    }

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning]);

  // --- actions ---
  const startTimer = useCallback(() => {
    if (!currentSpeakerRef.current || !currentSpeakerRef.current.rules) {
      showToast('Please set timing rules first', 'warning');
      return;
    }
    // baseElapsedRef is already set to current elapsed (from stopTimer or initial 0)
    const initialStatus = calculateStatus(baseElapsedRef.current, currentSpeakerRef.current.rules);
    setPageBackgroundFromStatus(initialStatus);
    previousStatusRef.current = initialStatus;
    setIsRunning(true);
  }, [showToast]);

  const stopTimer = useCallback(() => {
    baseElapsedRef.current = liveElapsedRef.current;
    setIsRunning(false);
  }, []);

  const resetTimer = useCallback(() => {
    setIsRunning(false);
    baseElapsedRef.current = 0;
    liveElapsedRef.current = 0;
    setElapsedTime(0);
    setCurrentStatus('blue');
    previousStatusRef.current = 'blue';
    setPageBackgroundFromStatus('blue');
  }, []);

  // Lightweight name-only update (no timer reset)
  const updateSpeakerName = useCallback((name) => {
    setCurrentSpeaker(prev => prev ? { ...prev, name } : null);
  }, []);

  /**
   * Detach the timer from the agenda without touching the agenda itself, so
   * finishing neither completes that row nor advances past it. Used when the
   * loaded row's role leaves the list and the Live tab lets go of it (#91).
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
    const rules = speaker.rules || roleRules[speaker.role] || DEFAULT_ROLE_RULES['Standard Speech'];
    setCurrentSpeaker({ ...speaker, rules });
    resetTimer();
  }, [roleRules, resetTimer]);

  /**
   * @param {Object} speaker
   * @param {{activate?: boolean, insertAfter?: string|null}} [options] - activate
   *   makes the new item the speaker the timer is on; insertAfter puts it right
   *   after that agenda id (#168: a speaker picked on the spot speaks next).
   *   Without insertAfter the item is appended, which is what the Agenda tab's
   *   form and the imports rely on. Same calls as the Zoom app's context.
   */
  const addToAgenda = useCallback((speaker, { activate = false, insertAfter: afterId = null } = {}) => {
    const id = Date.now().toString();
    const rules = speaker.rules || roleRules[speaker.role] || DEFAULT_ROLE_RULES['Standard Speech'];
    setAgenda(prev => insertAfter(prev, afterId, { id, name: speaker.name, role: speaker.role, rules, completed: false }));
    if (!activate && afterId) setWaitingSpeakerIds(prev => [...prev, id]);
    if (activate) {
      setCurrentSpeakerAction({ name: speaker.name, role: speaker.role, rules });
      setActiveSpeakerId(id);
    }
    trackEvent('speaker_added', { speaker_name: speaker.name || 'Unnamed', role: speaker.role });
    return id;
  }, [roleRules, setCurrentSpeakerAction]);

  const removeFromAgenda = useCallback((id) => {
    const itemToRemove = agenda.find(item => item.id === id);
    setAgenda(prev => prev.filter(item => item.id !== id));
    if (activeSpeakerId === id) setActiveSpeakerId(null);
    if (itemToRemove) trackEvent('speaker_removed', { speaker_name: itemToRemove.name || 'Unnamed', role: itemToRemove.role });
  }, [activeSpeakerId, agenda]);

  const reorderAgenda = useCallback((newOrder) => setAgenda(newOrder), []);

  /**
   * Rename an agenda speaker in place, keeping their position and role. The
   * current speaker follows along when it is the one being renamed, as in the
   * Zoom app's context.
   * @param {string} id - Agenda item id
   * @param {string} name - Corrected name
   */
  const renameAgendaSpeaker = useCallback((id, name) => {
    setAgenda(prev => prev.map(item => (item.id === id ? { ...item, name } : item)));
    setCurrentSpeaker(prev => (prev && activeSpeakerId === id ? { ...prev, name } : prev));
  }, [activeSpeakerId]);

  // Edit a speaker in place so their position in the agenda is preserved
  const updateAgendaItem = useCallback((id, speaker) => {
    const rules = speaker.rules || roleRules[speaker.role] || DEFAULT_ROLE_RULES['Standard Speech'];
    setAgenda(prev => prev.map(item => (item.id === id ? { ...item, name: speaker.name, role: speaker.role, rules } : item)));
    if (activeSpeakerId === id) {
      setCurrentSpeaker(prev => (prev ? { ...prev, name: speaker.name, role: speaker.role, rules } : prev));
    }
  }, [roleRules, activeSpeakerId]);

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
      const speakerData = { name: speaker.name, role: speaker.role };
      if (speaker.rules) speakerData.rules = speaker.rules;
      setCurrentSpeakerAction(speakerData);
      setActiveSpeakerId(id);
    }
  }, [agenda, setCurrentSpeakerAction]);

  // Simple Format import. A line gets a role only when its bracket names one
  // the dropdown offers. Any other line keeps the text as written, with no
  // rules, and the Agenda tab asks for its role: a guess times the speaker
  // with the wrong colours and nobody notices until the card changes (#91).
  const importBulkSpeakers = useCallback((text) => {
    const stamp = Date.now();
    const newItems = parseSimpleFormatText(text, roleOptions).map(({ name, role, roleText }, index) => ({
      id: `${stamp}-${index}`,
      name,
      role: role ?? roleText,
      ...(role && roleRules[role] && { rules: roleRules[role] }),
      completed: false,
    }));
    const needsRole = newItems.filter((item) => agendaItemNeedsRole(item, roleOptions)).length;
    setAgenda(prev => [...prev, ...newItems]);
    trackEvent('agenda_imported', {
      import_type: 'bulk',
      items_count: newItems.length,
      custom_role_count: newItems.filter((item) => customRoleNames.includes(item.role)).length,
      needs_role_count: needsRole,
    });
    return { count: newItems.length, needsRole };
  }, [roleRules, roleOptions, customRoleNames]);

  // EasySpeak import. As for Simple Format, a row gets a role only when it is
  // one the dropdown offers: the user's own role with the name the agenda uses,
  // else the built-in the row maps to while they still have it. Any other row
  // keeps the agenda's wording, with no rules, and the Agenda tab asks for its
  // role (#91). It used to get Standard Speech's rules under a role the user
  // had removed.
  const importEasySpeakSpeakers = useCallback((text) => {
    const stamp = Date.now();
    const newItems = parseEasySpeakText(text, roleOptions).map(({ name, role, roleText, originalShortRole }, index) => ({
      id: `${stamp}-${index}`,
      name,
      role: role ?? roleText,
      originalShortRole: originalShortRole || null,
      ...(role && roleRules[role] && { rules: roleRules[role] }),
      completed: false,
    }));
    const needsRole = newItems.filter((item) => agendaItemNeedsRole(item, roleOptions)).length;
    setAgenda(prev => [...prev, ...newItems]);
    trackEvent('agenda_imported', {
      import_type: 'easyspeak',
      items_count: newItems.length,
      custom_role_count: newItems.filter((item) => customRoleNames.includes(item.role)).length,
      needs_role_count: needsRole,
    });
    return { count: newItems.length, needsRole };
  }, [roleRules, roleOptions, customRoleNames]);

  // One paste box (#111): the text is read by whichever format it is in, with
  // that format's own import, so the rows are the ones its tab used to add.
  // A text no format claims adds nothing; the dialog asks what to do with it.
  const importAgendaText = useCallback((text) => {
    const { format } = matchAgendaFormat(text, roleOptions);
    if (format === 'easyspeak') return { format, ...importEasySpeakSpeakers(text) };
    if (format === 'simple') return { format, ...importBulkSpeakers(text) };
    return { format: null, count: 0, needsRole: 0 };
  }, [roleOptions, importEasySpeakSpeakers, importBulkSpeakers]);

  // Rows the Worker read (#111): an AI read of a text no format matched, or an
  // uploaded photo or document. As for Simple Format, a row gets a role only
  // when it is one the dropdown offers; any other keeps the role as written,
  // with no rules, and the Agenda tab asks for one (#91).
  const importAgendaItems = useCallback((items, { via = 'ai', source = 'paste', provider = null } = {}) => {
    const stamp = Date.now();
    const newItems = (items ?? []).map(({ name, role, roleText, originalShortRole }, index) => {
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
        ...(listed && roleRules[listed] && { rules: roleRules[listed] }),
        ...(listed && shortRole && { originalShortRole: shortRole }),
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
      const rules = currentSpeaker.rules;
      const grace = rules ? (rules.graceAfterRed ?? getDefaultGraceAfterRed(currentSpeaker.role)) : 30;
      const disqualified = rules ? elapsedTime > rules.red + grace : false;
      let comment = '';
      if (rules) {
        if (elapsedTime > rules.red) {
          comment = formatPassedRedComment(elapsedTime, rules.red);
          if (disqualified) comment += ' (Disqualified)';
        } else if (elapsedTime < rules.green) {
          comment = formatBeforeGreenComment(elapsedTime, rules.green);
        }
      }
      const record = addReport({ name: currentSpeaker.name, role: currentSpeaker.role, duration: elapsedTime, color: currentStatus, comments: comment, disqualified });
      // Queued, not awaited: FINISH hands the timer back to the organizer at
      // once, and a club that cannot be reached right now is a retry rather
      // than anything anybody has to see. A device with no club queues nothing.
      recordSpeech(record);
      trackEvent('speech_finished', { speaker_name: currentSpeaker.name || 'Unnamed', role: currentSpeaker.role, duration: elapsedTime, final_status: currentStatus });
      // Drives the periodic prompt cadence (see PeriodicPrompts).
      recordSpeechFinished();
      if (activeSpeakerId) markCompleted(activeSpeakerId);
      resetTimer();
      setActiveSpeakerId(null);
    }
  }, [currentSpeaker, elapsedTime, currentStatus, activeSpeakerId, addReport, markCompleted, resetTimer, formatPassedRedComment, formatBeforeGreenComment]);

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
   * taking a freshly published list, changes the answer they were seeded from.
   */
  const reloadRoleRules = useCallback(() => {
    setHiddenBuiltinRoles(resolveActiveHiddenBuiltins());
    setCustomRoleOrder(resolveActiveRoleOrder());
    setRoleRules(resolveActiveRules());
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
    rememberSpeakerDraft,
    recallSpeakerDraft,
    reports,
    roleRules,
    roleOptions,
    startTimer,
    stopTimer,
    resetTimer,
    setCurrentSpeaker: setCurrentSpeakerAction,
    updateSpeakerName,
    clearActiveSpeaker,
    addToAgenda,
    removeFromAgenda,
    reorderAgenda,
    renameAgendaSpeaker,
    updateAgendaItem,
    markCompleted,
    loadSpeakerFromAgenda,
    importBulkSpeakers,
    importEasySpeakSpeakers,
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
    rememberSpeakerDraft,
    recallSpeakerDraft,
    reports,
    roleRules,
    roleOptions,
    startTimer,
    stopTimer,
    resetTimer,
    setCurrentSpeakerAction,
    updateSpeakerName,
    clearActiveSpeaker,
    addToAgenda,
    removeFromAgenda,
    reorderAgenda,
    renameAgendaSpeaker,
    updateAgendaItem,
    markCompleted,
    loadSpeakerFromAgenda,
    importBulkSpeakers,
    importEasySpeakSpeakers,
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
