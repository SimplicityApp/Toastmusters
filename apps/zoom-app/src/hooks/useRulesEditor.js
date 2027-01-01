import { useState, useEffect, useMemo, useRef } from 'react';
import { useTimer } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { DEFAULT_ROLE_RULES, getDefaultGraceAfterRed, DEFAULT_CUSTOM_RULES, BREAK_ROLE, applyRoleListDiff, activeClubName, canPublishPresets, lapsedClubName, clubPresetsAvailable, clubPresetsLive, ensureForked, loadClub, loadClubPresets, presetSource, publishPresets, resetToClub, resolveActiveRules, switchToClubPresets, switchToPersonalPresets } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import { getSessionToken } from '../utils/zoomIdentity';
import { useTimeInputMode } from './useTimeInputMode';

/**
 * Everything the Roles & timing rules editor does, apart from how it looks:
 * the roles and their times as edited, new roles, removing and resetting, the
 * club's list (use it, use mine, reset to the club's), sharing a list with the
 * club, and saving.
 *
 * Lifted out of EditRulesModal unchanged so design B's rules sheet (plan 13)
 * edits the same rules without a second copy of the logic.
 *
 * Bulk edit roles (#241) works on the same draft: `bulkRules` / `bulkOrder`
 * are the list on screen for the text dialog, and `handleBulkApply` puts a
 * confirmed review into the draft as if each change were made by hand. Roles
 * it takes out wait in `removedRoles` until Save, so closing without saving
 * changes nothing.
 *
 * @param {{isOpen: boolean, onClose: () => void}} options
 * @returns {Object} state and handlers for a rules view
 */
export function useRulesEditor({ isOpen, onClose }) {
  const { roleRules, roleOptions, updateRoleRules, addRoleRules, removeRoleRules, resetAllRoleRulesToDefaults, reloadRoleRules } = useTimer();
  const { showToast } = useToast();
  const [editedRules, setEditedRules] = useState({});
  const [newRoleNames, setNewRoleNames] = useState({});
  // Saved roles a bulk edit took out of the list (#241). Removed for real only
  // on Save, unlike the Remove button, so Cancel leaves every role where it was.
  const [removedRoles, setRemovedRoles] = useState([]);
  const [showResetAllConfirm, setShowResetAllConfirm] = useState(false);
  const timeInputMode = useTimeInputMode();
  const prevOpenRef = useRef(false);

  // --- the club's list -----------------------------------------------------
  // Read once per open and kept in state, because every one of these answers
  // changes underneath the modal as soon as the switch moves or a publish lands.
  const [source, setSource] = useState(presetSource);
  const [publishing, setPublishing] = useState(false);
  const [showForkConfirm, setShowForkConfirm] = useState(false);
  const forkResolverRef = useRef(null);

  const clubName = activeClubName();
  const clubHasPresets = clubPresetsAvailable();
  // A lapse leaves the club's list where it is and simply stops applying it, so
  // the editor owes the timer an explanation rather than a silent reversion.
  const lapsedClub = lapsedClubName();
  const clubList = clubHasPresets ? loadClubPresets() : null;
  const clubId = loadClub()?.club?.id ?? null;
  const mayPublish = canPublishPresets();

  /** Re-seed the editor from whichever list just became live. */
  const showLiveList = () => {
    reloadRoleRules();
    const merged = resolveActiveRules();
    delete merged[BREAK_ROLE];
    setEditedRules(merged);
    setNewRoleNames({});
    setRemovedRoles([]);
    setSource(presetSource());
  };

  /**
   * The one confirmation that stands between the club's list and an edit.
   *
   * Resolved by the modal below rather than returned directly, so every
   * mutating path can `await` the same promise and do nothing at all on cancel.
   */
  const confirmFork = () => new Promise((resolve) => {
    forkResolverRef.current = resolve;
    setShowForkConfirm(true);
  });

  const settleFork = (confirmed) => {
    setShowForkConfirm(false);
    const resolve = forkResolverRef.current;
    forkResolverRef.current = null;
    resolve?.(confirmed);
  };

  /**
   * Add, update, remove and reset-all all run this first, so they cannot drift
   * into four behaviours. False means the timer cancelled: write nothing, and
   * leave the modal exactly as it was.
   */
  const guardEdit = async () => {
    const wasClubList = clubPresetsLive();
    const proceed = await ensureForked(confirmFork);
    if (proceed && wasClubList) {
      setSource(presetSource());
      trackEvent('club_presets_forked', { surface: 'zoom', club_id: clubId });
    }
    return proceed;
  };

  const handleUseClubPresets = () => {
    switchToClubPresets();
    showLiveList();
  };

  const handleUseMyPresets = () => {
    switchToPersonalPresets();
    showLiveList();
  };

  const handleResetToClub = () => {
    if (!resetToClub()) return;
    showLiveList();
    trackEvent('club_presets_reset', { surface: 'zoom', club_id: clubId });
  };

  // Initialize edited rules only when modal opens (not when roleRules changes while open)
  useEffect(() => {
    if (isOpen && !prevOpenRef.current) {
      setEditedRules({ ...roleRules });
      setNewRoleNames({});
      setRemovedRoles([]);
      setSource(presetSource());
    }
    prevOpenRef.current = isOpen;
  }, [isOpen, roleRules]);

  const handleRuleChange = (role, field, value) => {
    setEditedRules(prev => ({
      ...prev,
      [role]: {
        ...prev[role],
        [field]: value
      }
    }));
  };

  /** Add an unsaved row; returns its temp id, so a view can open that row for its name. */
  const handleAddRole = () => {
    const tempId = `__new_${Date.now()}`;
    setEditedRules(prev => ({
      ...prev,
      [tempId]: { ...DEFAULT_CUSTOM_RULES }
    }));
    setNewRoleNames(prev => ({ ...prev, [tempId]: 'New role' }));
    return tempId;
  };

  const handleNewRoleNameChange = (tempId, name) => {
    setNewRoleNames(prev => ({ ...prev, [tempId]: name }));
  };

  const handleRemoveNewRole = (tempId) => {
    setEditedRules(prev => {
      const next = { ...prev };
      delete next[tempId];
      return next;
    });
    setNewRoleNames(prev => {
      const next = { ...prev };
      delete next[tempId];
      return next;
    });
  };

  const handleRemoveRole = async (role) => {
    if (!(await guardEdit())) return;
    setEditedRules(prev => {
      const next = { ...prev };
      delete next[role];
      return next;
    });
    removeRoleRules(role);
  };

  // Break is not editable here: its thresholds are derived from the length
  // picked on the Live tab, so a hand-edited copy would be overwritten by the
  // next pick and mislead in the meantime. A role a bulk edit took out is gone
  // from the list already, though it is only removed on Save.
  const rolesToShow = useMemo(() => [
    ...(roleOptions ?? []).filter((role) => role !== BREAK_ROLE && !removedRoles.includes(role)),
    ...Object.keys(editedRules).filter((k) => k.startsWith('__new_'))
  ], [roleOptions, editedRules, removedRoles]);

  /**
   * The list on screen by name, for Bulk edit roles (#241): `bulkRules` maps
   * each name to the times its row shows, `bulkOrder` is the names in the
   * editor's order. A new row goes by its typed name and is left out while it
   * has none; a second row with a name already listed is left out too, as the
   * text can only hold one line per role. Built from the draft rather than
   * from storage, so the box opens on exactly what the editor is showing.
   */
  const { bulkRules, bulkOrder } = useMemo(() => {
    const rules = {};
    const order = [];
    for (const id of rolesToShow) {
      const isNew = id.startsWith('__new_');
      const name = isNew ? (newRoleNames[id] || '').trim() : id;
      if (!name || Object.hasOwn(rules, name)) continue;
      rules[name] = editedRules[id] ?? (isNew ? { ...DEFAULT_CUSTOM_RULES } : DEFAULT_ROLE_RULES[id] ?? { ...DEFAULT_CUSTOM_RULES });
      order.push(name);
    }
    return { bulkRules: rules, bulkOrder: order };
  }, [rolesToShow, editedRules, newRoleNames]);

  /**
   * Put a confirmed bulk edit (the ticked rows of diffRoleList) into the
   * draft: new rows, changed times, roles taken out. Nothing is stored here;
   * Save does that, with the same checks as a change made by hand (AC-14).
   */
  const handleBulkApply = (diff) => {
    const next = applyRoleListDiff(
      { ids: rolesToShow, editedRules, newRoleNames, removedRoles },
      diff,
      (i) => `__new_${Date.now()}_${i}`
    );
    setEditedRules(next.editedRules);
    setNewRoleNames(next.newRoleNames);
    setRemovedRoles(next.removedRoles);
  };

  /**
   * What "Share with my club" would send: the timings on screen right now.
   *
   * Built from the editor rather than from storage because the saves below run
   * inside a state updater, so what is on disk lags what the officer is looking
   * at by a render. A publish that silently shared the previous list would be
   * the worst possible bug in this feature.
   */
  const publishablePresets = () => {
    const rules = {};
    for (const role of rolesToShow) {
      const edited = editedRules[role];
      if (!edited) continue;
      const name = role.startsWith('__new_') ? (newRoleNames[role] || '').trim() : role;
      if (!name) continue;
      rules[name] = {
        green: edited.green,
        yellow: edited.yellow,
        red: edited.red,
        graceAfterRed: edited.graceAfterRed ?? getDefaultGraceAfterRed(name),
      };
    }
    return {
      rules,
      order: Object.keys(rules).filter((role) => !(role in DEFAULT_ROLE_RULES)),
      // A built-in missing from the list is a built-in the officer removed, and
      // every device in the club has to stop offering it.
      hiddenBuiltins: Object.keys(DEFAULT_ROLE_RULES).filter((role) => !(role in rules)),
    };
  };

  const handlePublish = async () => {
    if (publishing || !validate()) return;
    setPublishing(true);
    const result = await publishPresets(publishablePresets(), { getToken: getSessionToken });
    setPublishing(false);

    if (!result.ok) {
      showToast(
        result.error === 'forbidden'
          ? 'Only a club admin or editor can share presets.'
          : "Couldn't share these presets with your club. Try again.",
        'error'
      );
      return;
    }

    // rememberPublishedPresets already took the new list and version, so a
    // device sitting on the club's list is showing what was just shared.
    if (presetSource() === 'club') showLiveList();
    showToast(`Shared with ${clubName || 'your club'}.`, 'success');
    trackEvent('club_presets_published', {
      surface: 'zoom',
      club_id: clubId,
      role: loadClub()?.role ?? null,
      roles: Object.keys(publishablePresets().rules).length,
    });
  };

  /** Every reason the list on screen could not be saved or shared. */
  const validate = () => {
    const seenNames = new Set();

    for (const role of rolesToShow) {
      const rules = editedRules[role];
      if (!rules || rules.green <= 0 || rules.yellow <= rules.green || rules.red <= rules.yellow) {
        const displayName = role.startsWith('__new_') ? (newRoleNames[role] || role) : role;
        showToast(`Invalid timing rules for ${displayName}. Green must be > 0, Yellow must be > Green, and Red must be > Yellow.`, 'error');
        return false;
      }
      if (role.startsWith('__new_')) {
        const name = (newRoleNames[role] || '').trim();
        if (!name) {
          showToast('Please enter a name for the new role.', 'error');
          return false;
        }
        // A role a bulk edit took out is off the list already, so a new row
        // of its name brings it back (Save keeps it) rather than doubling it.
        if (seenNames.has(name) || (roleOptions.includes(name) && !removedRoles.includes(name))) {
          showToast(`A role named "${name}" already exists.`, 'error');
          return false;
        }
        seenNames.add(name);
      }
    }
    return true;
  };

  const handleSave = async () => {
    if (!validate()) return;
    // Nothing is written until the club's list has been forked, so cancelling
    // the confirmation leaves the modal open with the edit still on screen.
    if (!(await guardEdit())) return;

    // A new row named after a role a bulk edit took out brings that role back.
    // It is kept and given the row's times, never removed and added again: a
    // built-in removed would stay hidden, and come back as a role of its own.
    const revived = new Set(
      rolesToShow
        .filter((role) => role.startsWith('__new_'))
        .map((role) => (newRoleNames[role] || '').trim())
        .filter((name) => removedRoles.includes(name))
    );

    // Roles a bulk edit took out go now, as Remove takes them (a built-in is
    // hidden, a role of the user's own deleted).
    for (const role of removedRoles) {
      if (!revived.has(role)) removeRoleRules(role);
    }
    setRemovedRoles([]);

    /** Store a saved role's times, if they differ from what is stored. */
    const saveChanged = (role, rules) => {
      const oldRules = roleRules[role];
      const graceOld = oldRules?.graceAfterRed ?? getDefaultGraceAfterRed(role);
      const graceNew = rules.graceAfterRed ?? getDefaultGraceAfterRed(role);
      if (oldRules && (
        oldRules.green !== rules.green ||
        oldRules.yellow !== rules.yellow ||
        oldRules.red !== rules.red ||
        graceOld !== graceNew
      )) {
        updateRoleRules(role, rules);
        trackEvent('rules_edited', {
          role,
          new_rules: rules,
          previous_rules: oldRules
        });
      }
    };

    for (const role of rolesToShow) {
      const rules = editedRules[role];
      if (role.startsWith('__new_')) {
        const name = (newRoleNames[role] || '').trim();
        if (revived.has(name)) {
          saveChanged(name, rules);
        } else if (name) {
          addRoleRules(name, rules);
          trackEvent('role_added', { role: name, rules });
        }
      } else {
        saveChanged(role, rules);
      }
    }

    onClose();
  };

  const handleReset = (role) => {
    const defaultRules = DEFAULT_ROLE_RULES[role];
    if (!defaultRules) return;
    setEditedRules(prev => ({
      ...prev,
      [role]: { ...defaultRules }
    }));
  };

  const handleResetAll = () => {
    setShowResetAllConfirm(true);
  };

  const handleConfirmResetAll = async () => {
    setShowResetAllConfirm(false);
    if (!(await guardEdit())) return;
    resetAllRoleRulesToDefaults();
    setEditedRules(prev => ({
      ...DEFAULT_ROLE_RULES,
      ...Object.fromEntries(Object.entries(prev).filter(([k]) => !(k in DEFAULT_ROLE_RULES)))
    }));
    // Every built-in comes back with a reset, including one a bulk edit took out.
    setRemovedRoles(prev => prev.filter((role) => !(role in DEFAULT_ROLE_RULES)));
  };

  return {
    editedRules,
    newRoleNames,
    showResetAllConfirm,
    setShowResetAllConfirm,
    timeInputMode,
    source,
    publishing,
    showForkConfirm,
    clubName,
    clubHasPresets,
    lapsedClub,
    clubList,
    mayPublish,
    settleFork,
    handleUseClubPresets,
    handleUseMyPresets,
    handleResetToClub,
    handleRuleChange,
    handleAddRole,
    handleNewRoleNameChange,
    handleRemoveNewRole,
    handleRemoveRole,
    rolesToShow,
    removedRoles,
    bulkRules,
    bulkOrder,
    handleBulkApply,
    handlePublish,
    handleSave,
    handleReset,
    handleResetAll,
    handleConfirmResetAll,
  };
}
