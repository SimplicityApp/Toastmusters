import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { DEFAULT_ROLE_RULES, getDefaultGraceAfterRed, BREAK_ROLE, timingFor, withRoleRules, keepsTiming, timesInOrder, TYPING_PAUSE_MS, agendaItemNeedsRole, readAgendaText, readAgendaLines } from '@toastmaster-timer/shared';
import { calculateStatus, formatTime } from '@toastmaster-timer/shared';
import { saveAgenda, loadAgenda, saveReports, loadReports, saveRoleRules, saveRoleOrder, saveHiddenBuiltinRoles, clearAgenda, clearReports } from '@toastmaster-timer/shared';
import { insertAfter } from '@toastmaster-timer/shared';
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

  // The typed times as the speech will carry them, null while they are out of order.
  const typedTiming = useMemo(
    () => (typedTimes && timesInOrder(typedTimes) ? timingFor({ role: 'Custom', rules: typedTimes }, roleRules) : null),
    [typedTimes, roleRules],
  );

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
    setTypedTimes(null);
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

  /**
   * Let go of whoever was up, once FINISH or RESET has ended their speech: no name,
   * no agenda row, and the role's current rules. As in the Zoom app's context, which
   * says why it is here and not only in the tab's field.
   */
  const releaseSpeaker = useCallback(() => {
    setActiveSpeakerId(null);
    setCurrentSpeaker((prev) => prev && {
      ...withRoleRules(prev, roleRules),
      name: '',
      ...(prev.role === 'Custom' && timingFor({ role: 'Custom', rules: timesByHand }, roleRules)),
    });
  }, [roleRules, timesByHand]);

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
   *   makes the new item the speaker the timer is on; insertAfter puts it right
   *   after that agenda id (#168: a speaker picked on the spot speaks next).
   *   Without insertAfter the item is appended, which is what the Agenda tab's
   *   form and the imports rely on. Same calls as the Zoom app's context.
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
    // Only a new name: the speech under way keeps its times, whatever the row's are now.
    if (keepsTiming(agenda.find(item => item.id === id), speaker, roleRules)) {
      renameAgendaSpeaker(id, speaker.name);
      return;
    }
    const timing = timingFor(speaker, roleRules);
    if (activeSpeakerId === id) setTypedTimes(null);
    setAgenda(prev => prev.map(item => (item.id === id ? { ...item, name: speaker.name, role: speaker.role, ...timing } : item)));
    if (activeSpeakerId === id) {
      setCurrentSpeaker(prev => (prev ? { ...prev, name: speaker.name, role: speaker.role, ...timing } : prev));
    }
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
      const record = addReport({ name: currentSpeaker.name, role: currentSpeaker.role, duration: elapsedTime, color, comments: comment, disqualified });
      // Queued, not awaited: FINISH hands the timer back to the organizer at
      // once, and a club that cannot be reached right now is a retry rather
      // than anything anybody has to see. A device with no club queues nothing.
      recordSpeech(record);
      trackEvent('speech_finished', { role: currentSpeaker.role, duration: elapsedTime, final_status: color });
      // Drives the periodic prompt cadence (see PeriodicPrompts).
      recordSpeechFinished();
      if (activeSpeakerId) markCompleted(activeSpeakerId);
      resetTimer();
      releaseSpeaker();
    }
  }, [currentSpeaker, typedTiming, elapsedTime, currentStatus, activeSpeakerId, addReport, markCompleted, resetTimer, releaseSpeaker, formatPassedRedComment, formatBeforeGreenComment]);

  // An idle speaker shows the rules START will use, as in the Zoom app: after an
  // edit of the saved rules, wherever it was made, the copy they carry is old. A
  // speech under way, or paused, keeps the rules it started with.
  const idle = !isRunning && elapsedTime === 0;
  useEffect(() => {
    if (idle) setCurrentSpeaker((prev) => withRoleRules(prev, roleRules));
  }, [idle, roleRules]);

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
      if (status) setPageBackgroundFromStatus(status);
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
