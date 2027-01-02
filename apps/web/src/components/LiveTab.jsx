import { useState, useEffect, useLayoutEffect, useRef, useMemo, memo, lazy, Suspense } from 'react';
import { useTimer, useTimerTick } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { Play, Square, RotateCcw, Image, Volume2, Lock } from 'lucide-react';
import SpeakerInput from './SpeakerInput';
import TimerDisplay from './TimerDisplay';
const EditRulesModal = lazy(() => import('./EditRulesModal'));
const CardImagesModal = lazy(() => import('./CardImagesModal'));
const SoundsModal = lazy(() => import('./SoundsModal'));
import TimeInput, { TimeInputModeToggle } from './TimeInput';
import { DEFAULT_ROLE_RULES, DEFAULT_CUSTOM_RULES, timingFor, timesInOrder, saveTimeInputMode, initCardImages, subscribeCardImages, agendaItemNeedsRole, loadSpeakerInsertPosition, saveSpeakerInsertPosition, loadSpeakerEnterAction, saveSpeakerEnterAction, addPlan, afterQueue, pendingChanges, findOnAgenda, nameFieldAction, actionLabels, countSpeakerTimed } from '@toastmaster-timer/shared';
import { setPageBackgroundFromStatus } from '../utils/pageBackground';
import { parseSpeakerFromSearch, stripSpeakerParams } from '../utils/speakerDeepLink';
import { getCardImageUrl, preloadCardImages } from '../utils/cardArtwork';
import { trackEvent } from '../utils/posthog';
import { useClub } from '../hooks/useClub';
import { SOUNDS_LOCK_MESSAGES, useSoundsAccess } from '../hooks/useSounds';
import { useTimeInputMode } from '../hooks/useTimeInputMode';
import { clubBadgePlacement } from '@toastmaster-timer/shared';

/** Who is on the clock, as far as the name field and role picker care: the row, the name and the role. */
const speakerKey = (rowId, speaker) => (speaker ? [rowId ?? '', speaker.name || '', speaker.role || ''].join('\u0000') : null);

const PREVIEW_COLORS = [
  { color: 'blue', hex: '#1e3a5f' },
  { color: 'green', hex: '#22c55e' },
  { color: 'yellow', hex: '#eab308' },
  { color: 'red', hex: '#dc2626' },
];

export default memo(function LiveTab({ onTimerStart }) {
  const { isRunning, elapsedTime, currentStatus } = useTimerTick();
  const {
    currentSpeaker,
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
  // The club's brand kit, so the card carries the club's identity here the same
  // way it does in the meeting.
  const { kit: clubKit } = useClub();

  // The role the picker starts on: Standard Speech, unless this device or its
  // club removed it from the list. A <select> whose value is not among its
  // options shows the first option while the state keeps the removed role, and
  // START then finds no rules for it ("Please set timing rules first").
  const defaultRole = roleOptions.includes('Standard Speech') ? 'Standard Speech' : roleOptions[0] || 'Standard Speech';

  // An agenda row whose role is not one the user can pick (#91). The Agenda
  // tab highlights it and asks for the role; nothing here may load it, because
  // loading it would time the speaker under a role nobody chose.
  const needsRole = (item) => agendaItemNeedsRole(item, roleOptions);
  const askForRole = (item) =>
    showToast(`Pick a role for ${item.name || 'this speaker'} on the Agenda tab first`, 'warning');

  // What the name field and the role picker show. With an agenda row loaded
  // these are a staged edit of that row, which only Update (or Enter) writes to
  // the row and the clock together (#168, as in the Zoom app); with none loaded
  // they label the clock as they change. A staged edit left behind by a tab
  // switch (this tab unmounts) comes back with the same row loaded. The row let
  // go of for a quick timing lives in the timer context for the same reason.
  const [restoredDraft] = useState(() => {
    const draft = recallSpeakerDraft();
    return draft && activeSpeakerId && draft.rowId === activeSpeakerId ? draft : null;
  });
  const [speakerName, setSpeakerName] = useState(restoredDraft ? restoredDraft.name : currentSpeaker?.name || '');
  const [selectedRole, setSelectedRole] = useState(restoredDraft ? restoredDraft.role : currentSpeaker?.role || defaultRole);
  // Where a speaker added on the spot goes, and what Enter does in the name
  // field. Synced settings, shared with both looks of the Zoom app.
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
  const timeInputMode = useTimeInputMode();
  const [showEditRulesModal, setShowEditRulesModal] = useState(false);
  const [showCardImagesModal, setShowCardImagesModal] = useState(false);
  const [showSoundsModal, setShowSoundsModal] = useState(false);
  const { lockReason: soundsLockReason } = useSoundsAccess();
  // Bumped on upload/reset so the tile and page background re-read the images.
  const [, setCardImagesGeneration] = useState(0);
  const [previewColor, setPreviewColor] = useState(null);
  const initializedRef = useRef(false);
  const isLocalNameEdit = useRef(false);

  // Custom card images load from IndexedDB asynchronously at startup; until
  // then a selected custom set resolves to the built-in fallback. Once they
  // are in, re-render the tile and repaint the page with whatever is showing.
  const shownStatusRef = useRef('blue');
  shownStatusRef.current = previewColor || currentStatus || 'blue';
  useEffect(() => {
    let cancelled = false;
    initCardImages().then(() => {
      if (cancelled) return;
      setCardImagesGeneration((generation) => generation + 1);
      setPageBackgroundFromStatus(shownStatusRef.current);
      preloadCardImages();
    });
    return () => { cancelled = true; };
  }, []);

  // The club's card set arrives, changes or goes away while the page is open.
  useEffect(() => subscribeCardImages(() => {
    setCardImagesGeneration((generation) => generation + 1);
    setPageBackgroundFromStatus(shownStatusRef.current);
    preloadCardImages();
  }), []);

  // On mount, seed the speaker. A "Time this" deep link (?role=...&name=...)
  // wins when nothing is loaded yet and the timer is idle; otherwise the
  // default role applies. A speaker that is already there (restored state)
  // is left alone. Either way the link params are consumed off the URL.
  //
  // A layout effect, so it runs before anyone can use the picker. As a plain
  // effect it ran a moment after the draw and replaced a role picked in between.
  useLayoutEffect(() => {
    if (initializedRef.current || !selectedRole || !roleRules || Object.keys(roleRules).length === 0) return;
    if (!currentSpeaker) {
      const linked = isRunning ? null : parseSpeakerFromSearch(window.location.search, roleOptions);
      if (linked) {
        setSpeakerName(linked.name);
        setSelectedRole(linked.role);
        setCurrentSpeaker({ name: linked.name, role: linked.role });
      } else {
        setCurrentSpeaker({ name: '', role: selectedRole });
      }
    }
    stripSpeakerParams();
    initializedRef.current = true;
  }, [roleRules, roleOptions, selectedRole, currentSpeaker, setCurrentSpeaker, isRunning]);

  // The agenda row the timer is on, if it is still on the agenda.
  const loadedRow = activeSpeakerId ? agenda.find((item) => item.id === activeSpeakerId) || null : null;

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
    } else {
      setSpeakerName('');
      setSelectedRole(defaultRole);
    }
  }, [currentSpeaker]);

  // The selected role left the list (removed in Edit Rules, or by a club
  // publish): move to the default rather than leave START with no rules. Never
  // under a speech in progress, which carries its own rules on the speaker.
  //
  // Except for an agenda row that now needs a role: moving it to the default
  // would time that speaker under a role nobody picked, which is the guess #91
  // removed. Let go of the row instead, and say where its role is picked. The
  // suggestions and FINISH refuse such a row before it loads; this catches a
  // row whose role goes away while it is up.
  const speechActive = isRunning || elapsedTime > 0;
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

  useEffect(() => {
    if (isRunning) setPreviewColor(null);
  }, [isRunning]);

  // The role the timer uses: the loaded row's until Update, whatever the role
  // picker holds; a quick timing takes the picker's at once. The rules line says
  // this one, not a staged one.
  const roleOnClock = loadedRow && currentSpeaker ? currentSpeaker.role : selectedRole;

  // Keep a staged edit where a remount can find it (see restoredDraft).
  useEffect(() => {
    const changes = pendingChanges({ row: loadedRow, name: speakerName, role: selectedRole });
    rememberSpeakerDraft(changes ? { rowId: loadedRow.id, name: speakerName, role: selectedRole } : null);
  }, [loadedRow, speakerName, selectedRole, rememberSpeakerDraft]);

  const handleSpeakerChange = (name) => {
    setSpeakerName(name || '');
    // A loaded row's name is staged until Update; only a quick timing labels the
    // clock as it is typed.
    if (loadedRow) return;
    isLocalNameEdit.current = true;
    updateSpeakerName(name || '');
  };

  // Picking someone off the agenda loads their row, as in the Zoom app (#168):
  // without that link FINISH can neither tick them off nor move to whoever is
  // next.
  const handleSelectSuggestion = (item) => {
    if (needsRole(item)) {
      askForRole(item);
      return;
    }
    setSpeakerName(item.name);
    setSelectedRole(item.role);
    if (item.id && agenda.some((row) => row.id === item.id)) {
      loadSpeakerFromAgenda(item.id);
      return;
    }
    const rules = rulesFor(item.role);
    setCurrentSpeaker({ name: item.name, role: item.role, ...(rules && { rules }) });
  };

  /** The rules a role carries on the speaker: Custom's, if set by hand here. */
  const rulesFor = (role) => (role === 'Custom' && selectedRole === 'Custom' && timesByHand) || undefined;

  const handleRoleChange = (role) => {
    setSelectedRole(role);
    if (role !== selectedRole) setTimesByHand(null);
    // With a row loaded the role is staged with the name until Update; a quick
    // timing takes it on the clock now.
    if (!loadedRow) {
      const rules = rulesFor(role);
      setCurrentSpeaker({ name: speakerName || '', role, ...(rules && { rules }) });
    }
    (window.requestIdleCallback || setTimeout)(() => trackEvent('speaker_role_changed', { role }));
  };

  /**
   * Put a speaker on the agenda from the add panel (or "Save to the agenda", or
   * Enter with the setting on "add"): right after the loaded row, or the row let
   * go of for a quick timing, unless the setting says at the end. Never onto the
   * timer while a speech is in progress; FINISH moves to them.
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
  };

  /** Write the staged name and role to the loaded row and to the clock together. */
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

  /** Enter in the name field: what its filled button does, or nothing with no row loaded. */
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

  /** Let go of the loaded row and time whoever is speaking off the agenda. */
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
  };

  /**
   * Load the row let go of for a quick timing, as picking it from the list does.
   * Not while that timing is under way: loading resets the clock, and the
   * speech would go unreported (actionLabels offers no button then either).
   */
  const handleBackToAgenda = () => {
    const row = releasedRowId && !speechActive ? agenda.find((item) => item.id === releasedRowId) : null;
    if (row) handleSelectSuggestion(row);
  };

  /** Put the quick-timed name on the agenda, under the role shown. */
  const handleSaveToAgenda = () => {
    if (loadedRow) return;
    handleAddSpeaker(speakerName, selectedRole);
  };

  // The same bundle the Zoom app's speaker controls take (packages/ui
  // SpeakerEntry), so the web shows the same parts in the same words.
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
    clockRole: currentSpeaker?.role || selectedRole,
    insertPosition: speakerInsertPosition,
    enterAction: speakerEnterAction,
    onCommit: handleCommitSpeakerName,
    onUpdate: handleUpdate,
    onUndo: handleUndo,
    onAddSpeaker: handleAddSpeaker,
    onSwitchToQuickTiming: handleSwitchToQuickTiming,
    onBackToAgenda: handleBackToAgenda,
    onSaveToAgenda: handleSaveToAgenda,
    onInsertPositionChange: (position) => {
      setSpeakerInsertPosition(position);
      saveSpeakerInsertPosition(position);
    },
    onEnterActionChange: (action) => {
      setSpeakerEnterAction(action);
      saveSpeakerEnterAction(action);
    },
  };

  const handleCustomRuleChange = (field, value) => {
    const newRules = { ...customRules, [field]: value };
    // Typed back to the saved times, none are set by hand.
    setTimesByHand(timingFor({ role: 'Custom', rules: newRules }, roleRules).savedTimes ? null : newRules);
    // A Custom role staged for a loaded row takes these rules on Update instead.
    if (selectedRole !== 'Custom' || (loadedRow && currentSpeaker?.role !== 'Custom')) return;
    if (speechActive) {
      // Setting the speaker would end their speech (#384). A swatch held up in a
      // pause gives way, as on CONTINUE: what shows is the speech's own colour.
      setTypedTimes(newRules);
      if (previewColor) {
        setPreviewColor(null);
        setPageBackgroundFromStatus(currentStatus);
      }
    } else {
      setCurrentSpeaker({ name: (loadedRow ? currentSpeaker?.name : speakerName) || '', role: 'Custom', rules: newRules });
    }
  };
  const formatTimeReadable = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins === 0) return `${secs} second${secs !== 1 ? 's' : ''}`;
    if (secs === 0) return `${mins} minute${mins !== 1 ? 's' : ''}`;
    return `${mins} min ${secs} sec`;
  };
  // The rules the timer uses: a role staged for a loaded row shows in the Update
  // button, and here only once it is saved.
  const roleExplanation = useMemo(() => {
    const rules = roleRules[roleOnClock] || DEFAULT_ROLE_RULES[roleOnClock] || DEFAULT_ROLE_RULES['Standard Speech'];
    return `Green: ${formatTimeReadable(rules.green)}, Yellow: ${formatTimeReadable(rules.yellow)}, Red: ${formatTimeReadable(rules.red)}`;
  }, [roleOnClock, roleRules]);

  const handlePreviewColor = (color) => {
    // Times typed a moment ago go on the clock first, or their colour would cover the swatch.
    takeTypedTimes();
    if (color === previewColor) {
      setPreviewColor(null);
      setPageBackgroundFromStatus(currentStatus);
    } else {
      setPreviewColor(color);
      setPageBackgroundFromStatus(color);
    }
  };

  const handleStart = () => {
    // With a row loaded the field and the role picker may hold a staged edit,
    // which only Update writes: START times the speaker as loaded, and never
    // writes to the agenda.
    const name = (loadedRow ? currentSpeaker?.name : speakerName) || '';
    const role = loadedRow && currentSpeaker ? currentSpeaker.role : selectedRole;
    if (role === 'Custom') {
      if (!timesInOrder(customRules)) {
        showToast('Invalid timing rules. Green must be > 0, Yellow must be > Green, and Red must be > Yellow.', 'error');
        return;
      }
    }
    const rules = role === 'Custom' ? customRules : roleRules[role];
    if (!rules) {
      showToast('Please set timing rules first', 'warning');
      return;
    }
    setCurrentSpeaker({ name, role, ...(role === 'Custom' && { rules }) });
    startTimer();
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_started', {
      role,
      ...countSpeakerTimed({ name, role }),
    }));
    onTimerStart?.();
  };

  const handleContinue = () => {
    startTimer();
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_continued', { role: selectedRole, elapsed_time: elapsedTime }));
    onTimerStart?.();
  };
  const handleStop = () => {
    stopTimer();
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_stopped', { role: selectedRole, elapsed_time: elapsedTime }));
  };
  const handleReset = () => {
    (window.requestIdleCallback || setTimeout)(() => trackEvent('timer_reset', { role: selectedRole, elapsed_time: elapsedTime }));
    resetTimer();
    setSpeakerName('');
    releaseSpeaker();
  };
  const handleFinish = () => {
    const currentAgendaId = activeSpeakerId;
    finishCurrentSpeech();
    if (currentAgendaId) {
      const currentIndex = agenda.findIndex(item => item.id === currentAgendaId);
      const nextSpeaker = agenda.slice(currentIndex + 1).find(item => !item.completed);
      // Next up has no role the user picked (#91): leave them unloaded rather
      // than time them under whatever role is showing, and say why the running
      // order stopped. Not skipped either: the order is the club's.
      if (nextSpeaker && needsRole(nextSpeaker)) {
        askForRole(nextSpeaker);
      } else if (nextSpeaker) {
        loadSpeakerFromAgenda(nextSpeaker.id);
        setSpeakerName(nextSpeaker.name || '');
        setSelectedRole(nextSpeaker.role);
        return;
      }
    }
    setSpeakerName('');
  };

  return (
    <div className="p-4 space-y-4 relative">
      <SpeakerInput
        value={speakerName}
        onChange={handleSpeakerChange}
        onRoleChange={handleRoleChange}
        selectedRole={selectedRole}
        roleOptions={roleOptions}
        onEditRules={() => setShowEditRulesModal(true)}
        agendaItems={agenda}
        onSelectSuggestion={handleSelectSuggestion}
        entry={speakerEntry}
      />
      {selectedRole !== 'Custom' && (
        <p className="text-xs text-gray-500 mt-1">Timing rules: {roleExplanation}</p>
      )}
      {selectedRole === 'Custom' && (
        <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 space-y-3">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-gray-700">Custom Timing Rules</h3>
            <TimeInputModeToggle mode={timeInputMode} onModeChange={saveTimeInputMode} />
          </div>
          <div className="flex flex-col items-center gap-2">
            <TimeInput layout="inline" label="Green" value={customRules.green} onChange={(v) => handleCustomRuleChange('green', v)} />
            <TimeInput layout="inline" label="Yellow" value={customRules.yellow} onChange={(v) => handleCustomRuleChange('yellow', v)} />
            <TimeInput layout="inline" label="Red" value={customRules.red} onChange={(v) => handleCustomRuleChange('red', v)} />
            <TimeInput layout="inline" label="Grace" value={customRules.graceAfterRed ?? DEFAULT_CUSTOM_RULES.graceAfterRed} onChange={(v) => handleCustomRuleChange('graceAfterRed', v)} />
          </div>
          {!timesInOrder(customRules) && (
            <div className="text-xs text-red-600">Green &gt; 0, Yellow &gt; Green, Red &gt; Yellow</div>
          )}
        </div>
      )}

      <TimerDisplay
        elapsedTime={elapsedTime}
        status={previewColor || currentStatus}
        rules={currentSpeaker?.rules}
        backgroundImage={getCardImageUrl(previewColor || currentStatus)}
        clubKit={clubKit}
        badgePlacement={clubKit ? clubBadgePlacement() : null}
      />

      {!isRunning && (
        <div className="flex items-center justify-center gap-3">
          <span className="text-xs text-gray-500">Preview:</span>
          {PREVIEW_COLORS.map(({ color, hex }) => (
            <button
              key={color}
              data-ph-capture-attribute-control={`preview-${color}`}
              onClick={() => handlePreviewColor(color)}
              className={`w-8 h-8 rounded-full transition-all ${previewColor === color ? 'ring-2 ring-offset-2 ring-gray-400 scale-110' : 'opacity-70 hover:opacity-100'}`}
              style={{ backgroundColor: hex }}
            />
          ))}
          <button
            data-ph-capture-attribute-control="card-images"
            onClick={() => setShowCardImagesModal(true)}
            className="p-1.5 rounded-lg text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors"
            title="Customize card images"
            aria-label="Customize card images"
          >
            <Image className="h-4 w-4" />
          </button>
          {/* Shown even when locked, so free users can see what Pro adds. The
              modal still opens; its controls are what is locked. */}
          <button
            data-ph-capture-attribute-control="sounds"
            onClick={() => setShowSoundsModal(true)}
            className={`relative p-1.5 rounded-lg hover:bg-gray-100 transition-colors ${
              soundsLockReason ? 'text-gray-300 hover:text-gray-400' : 'text-gray-500 hover:text-gray-700'
            }`}
            title={soundsLockReason ? SOUNDS_LOCK_MESSAGES[soundsLockReason] : 'Sounds'}
            aria-label={soundsLockReason ? `Sounds (locked): ${SOUNDS_LOCK_MESSAGES[soundsLockReason]}` : 'Sounds'}
          >
            <Volume2 className="h-4 w-4" />
            {soundsLockReason && (
              <Lock className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5 text-gray-500" aria-hidden="true" />
            )}
          </button>
        </div>
      )}

      <div className="space-y-2 pb-20">
        {isRunning ? (
          <div className="flex gap-2">
            <button data-ph-capture-attribute-control="timer-stop" onClick={handleStop} className="flex-1 bg-red-500 hover:bg-red-600 text-white font-semibold py-3 px-4 rounded-lg flex items-center justify-center gap-2">
              <Square className="h-5 w-5" /> STOP
            </button>
            <button data-ph-capture-attribute-control="timer-finish" onClick={handleFinish} className="flex-1 bg-blue-500 hover:bg-blue-600 text-white font-semibold py-3 px-4 rounded-lg">
              FINISH
            </button>
          </div>
        ) : elapsedTime === 0 ? (
          <>
            <div className="flex gap-2">
              <button data-ph-capture-attribute-control="timer-start" onClick={handleStart} className="flex-1 bg-green-500 hover:bg-green-600 text-white font-semibold py-3 px-4 rounded-lg flex items-center justify-center gap-2">
                <Play className="h-5 w-5" /> START
              </button>
            </div>
            <div className="flex gap-2">
              <button data-ph-capture-attribute-control="timer-reset" onClick={handleReset} className="flex-1 bg-gray-500 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2">
                <RotateCcw className="h-4 w-4" /> RESET
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex gap-2">
              <button data-ph-capture-attribute-control="timer-continue" onClick={handleContinue} className="flex-1 bg-green-500 hover:bg-green-600 text-white font-semibold py-3 px-4 rounded-lg flex items-center justify-center gap-2">
                <Play className="h-5 w-5" /> CONTINUE
              </button>
            </div>
            <div className="flex gap-2">
              <button data-ph-capture-attribute-control="timer-reset" onClick={handleReset} className="flex-1 bg-gray-500 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2">
                <RotateCcw className="h-4 w-4" /> RESET
              </button>
              <button data-ph-capture-attribute-control="timer-finish" onClick={handleFinish} className="flex-1 bg-blue-500 hover:bg-blue-600 text-white font-semibold py-2 px-4 rounded-lg">
                FINISH
              </button>
            </div>
          </>
        )}
      </div>

      {showEditRulesModal && (
        <Suspense fallback={null}>
          <EditRulesModal isOpen={showEditRulesModal} onClose={() => setShowEditRulesModal(false)} />
        </Suspense>
      )}

      {showCardImagesModal && (
        <Suspense fallback={null}>
          <CardImagesModal
            isOpen={showCardImagesModal}
            onClose={() => setShowCardImagesModal(false)}
            onImagesChanged={() => {
              setCardImagesGeneration((generation) => generation + 1);
              // Repaint the page with the new artwork for whatever is showing,
              // and warm the other cards so the coming switches don't decode.
              setPageBackgroundFromStatus(previewColor || currentStatus || 'blue');
              preloadCardImages();
            }}
          />
        </Suspense>
      )}

      {showSoundsModal && (
        <Suspense fallback={null}>
          <SoundsModal isOpen={showSoundsModal} onClose={() => setShowSoundsModal(false)} />
        </Suspense>
      )}
    </div>
  );
});
