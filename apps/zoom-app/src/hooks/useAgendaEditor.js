import { useCallback, useMemo, useRef, useState } from 'react';
import { useTimer } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { trackEvent } from '../utils/posthog';
import { getSessionToken } from '../utils/zoomIdentity';
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import {
  DEFAULT_ROLE_RULES,
  DEFAULT_CUSTOM_RULES,
  loadTimeInputMode,
  agendaItemNeedsRole,
  agendaReadRoles,
  agendaReadRoleTimes,
  readAgendaText,
  readAgendaForImport,
  rolesToCreate,
  checkRolesToCreate,
  clubPresetsLive,
  ensureForked,
  loadClub,
} from '@toastmaster-timer/shared';
import { useAgendaImport } from '@toastmaster-timer/ui/AgendaImport';
import { useCreateRoles } from '@toastmaster-timer/ui/CreateRolesPanel';
import { useAgendaAiAccess } from './useAgendaAi';

/**
 * Everything the Agenda tab does, apart from how it looks: importing an agenda
 * from one paste box (and, for Pro, with an AI read or an upload, #111),
 * adding, editing, reordering and removing rows, picking a role for a row that
 * needs one, and loading a row onto the timer.
 *
 * Lifted out of AgendaTab unchanged so design B's Agenda tab (plan 13) draws
 * the same agenda without a second copy of the logic.
 *
 * Create these roles (#241): the import dialog offers to create the roles its
 * rows name that the user does not have, and so does the "rows need a role"
 * banner for rows already in the agenda (`agendaCreate`). Both add the roles
 * as Roles & timing rules' Save does, after the same confirmation when the
 * club's list is live (`showForkConfirm`, drawn by each tab).
 *
 * @param {{onSwitchToLive?: () => void}} options
 * @returns {Object} state and handlers for an agenda view
 */
export function useAgendaEditor({ onSwitchToLive } = {}) {
  const {
    agenda,
    activeSpeakerId,
    addToAgenda,
    removeFromAgenda,
    reorderAgenda,
    updateAgendaItem,
    loadSpeakerFromAgenda,
    importBulkSpeakers,
    importAgendaText,
    importAgendaItems,
    clearAllAgenda,
    roleRules,
    roleOptions,
    addRoleRules,
  } = useTimer();
  const { showToast } = useToast();
  // Standard Speech unless it was removed in Edit Rules; then the first listed
  // role, so the picker never shows one role while saving another.
  const defaultRole = roleOptions.includes('Standard Speech') ? 'Standard Speech' : roleOptions[0] || 'Standard Speech';
  const needsRole = (item) => agendaItemNeedsRole(item, roleOptions);
  const needsRoleCount = agenda.filter(needsRole).length;

  const [showImportModal, setShowImportModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [newSpeakerName, setNewSpeakerName] = useState('');
  const [newSpeakerRole, setNewSpeakerRole] = useState(defaultRole);
  const [customRules, setCustomRules] = useState({ ...DEFAULT_CUSTOM_RULES });
  const [timeInputMode, setTimeInputMode] = useState(loadTimeInputMode);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteItemId, setDeleteItemId] = useState(null);
  const [showClearAllConfirm, setShowClearAllConfirm] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragEnd = (event) => {
    const { active, over } = event;

    if (active.id !== over.id) {
      const oldIndex = agenda.findIndex((item) => item.id === active.id);
      const newIndex = agenda.findIndex((item) => item.id === over.id);
      const newOrder = arrayMove(agenda, oldIndex, newIndex);
      reorderAgenda(newOrder);
      
      // Track agenda reordered
      const movedItem = agenda[oldIndex];
      trackEvent('agenda_reordered', {
        speaker_name: movedItem?.name || 'Unnamed',
        old_index: oldIndex,
        new_index: newIndex
      });
    }
  };

  // --- Create these roles (#241) -------------------------------------------
  // A club device makes its own copy of the club's list first, as Save does,
  // or the new roles would land in personal keys behind the club's.
  const [showForkConfirm, setShowForkConfirm] = useState(false);
  const forkResolverRef = useRef(null);
  const confirmFork = () =>
    new Promise((resolve) => {
      forkResolverRef.current = resolve;
      setShowForkConfirm(true);
    });
  const settleFork = (confirmed) => {
    setShowForkConfirm(false);
    const resolve = forkResolverRef.current;
    forkResolverRef.current = null;
    resolve?.(confirmed);
  };
  const planRoles = useCallback((rows) => rolesToCreate(rows, roleOptions), [roleOptions]);
  const checkRoles = useCallback((rows) => checkRolesToCreate(rows, roleOptions), [roleOptions]);
  /** Add the roles the panel passed; the names added, or null when the fork was cancelled. */
  const createRoles = async (roles, { step, ...meta } = {}) => {
    const wasClubList = clubPresetsLive();
    if (!(await ensureForked(confirmFork))) return null;
    if (wasClubList) trackEvent('club_presets_forked', { surface: 'zoom', club_id: loadClub()?.club?.id ?? null });
    for (const { name, rules } of roles) {
      addRoleRules(name, rules);
      trackEvent('role_added', { role: name, rules, surface: 'agenda' });
    }
    trackEvent('agenda_roles_created', { ...meta, created: roles.length, step });
    return roles.map((role) => role.name);
  };

  // From the banner: the rows already in the agenda that need a role. Each
  // role the panel lists knows its rows by their place in this list, kept
  // with their ids when the panel opens.
  const agendaRoleRows = useMemo(
    () => agenda.map((item) => (agendaItemNeedsRole(item, roleOptions) ? { roleText: item.role, slotLength: item.slotLength } : {})),
    [agenda, roleOptions]
  );
  const agendaToCreate = useMemo(() => rolesToCreate(agendaRoleRows, roleOptions), [agendaRoleRows, roleOptions]);
  const agendaIdsRef = useRef([]);
  const agendaCreate = useCreateRoles({
    checkRoles,
    createRoles: (roles, meta) => createRoles(roles, { ...meta, step: 'agenda' }),
    notify: showToast,
    onCreated: (roles) => {
      for (const role of roles) {
        for (const index of role.rows) {
          const item = agenda.find((row) => row.id === agendaIdsRef.current[index]);
          if (item) updateAgendaItem(item.id, { name: item.name, role: role.name, rules: role.rules });
        }
      }
    },
  });
  const openAgendaCreate = () => {
    if (agendaToCreate.length === 0) return;
    agendaIdsRef.current = agenda.map((item) => item.id);
    agendaCreate.start(agendaToCreate);
  };

  // The import dialog (#111). The reader counts what a paste holds before it
  // is added; the AI reader is told the roles this user can pick.
  const aiAccess = useAgendaAiAccess();
  const matchImport = useCallback(
    (text, { aliases } = {}) => {
      const { ok, items, leftOut, unused } = readAgendaText(text, roleOptions, { aliases });
      // Counted the way importAgendaText will store the rows: the role the agenda names, else the role as written.
      const needs = (item) => agendaItemNeedsRole({ role: item.role ?? item.roleText ?? '' }, roleOptions);
      const unmatched = items.filter(needs).map((item) => ({ roleText: item.roleText, slotLength: item.slotLength }));
      return { recognised: ok, count: items.length, needsRole: unmatched.length, leftOut, unused, unmatched };
    },
    [roleOptions]
  );
  // A row the Worker read has a role only when it names one of this user's roles.
  const readRowNeedsRole = useCallback((item) => !roleOptions.includes(item.role), [roleOptions]);
  const readImport = useCallback(
    (input) =>
      readAgendaForImport({
        ...input,
        roles: agendaReadRoles(roleOptions),
        roleTimes: agendaReadRoleTimes(roleOptions, roleRules),
        getToken: getSessionToken,
      }),
    [roleOptions, roleRules]
  );
  const importFlow = useAgendaImport({
    match: matchImport,
    importText: importAgendaText,
    importLines: importBulkSpeakers,
    importItems: importAgendaItems,
    read: readImport,
    itemNeedsRole: readRowNeedsRole,
    ai: aiAccess,
    notify: showToast,
    onUpgrade: () => {
      trackEvent('agenda_ai_upgrade_opened', {});
      setShowUpgrade(true);
    },
    onDone: () => setShowImportModal(false),
    planRoles,
    checkRoles,
    createRoles,
  });
  const openImport = () => {
    importFlow.reset();
    setShowImportModal(true);
  };
  const closeImport = () => {
    importFlow.reset();
    setShowImportModal(false);
  };

  const handleAdd = () => {
    if (newSpeakerName.trim()) {
      const speakerData = {
        name: newSpeakerName.trim(),
        role: newSpeakerRole,
      };
      // If Custom role, include custom rules
      if (newSpeakerRole === 'Custom') {
        speakerData.rules = customRules;
      }
      addToAgenda(speakerData);
      setNewSpeakerName('');
      setNewSpeakerRole(defaultRole);
      setCustomRules({ ...DEFAULT_CUSTOM_RULES });
      setShowAddModal(false);
    }
  };

  const handleEdit = (item) => {
    setEditItem(item);
    setNewSpeakerName(item.name);
    // A role that isn't listed can't be shown by the select; start on "Pick a role…".
    setNewSpeakerRole(needsRole(item) ? '' : item.role);
    // If item has custom rules, load them (merge so missing graceAfterRed is filled)
    if (item.role === 'Custom' && item.rules) {
      setCustomRules({ ...DEFAULT_CUSTOM_RULES, ...item.rules });
    } else {
      setCustomRules({ ...DEFAULT_CUSTOM_RULES });
    }
    setShowAddModal(true);
  };

  const handleUpdate = () => {
    if (editItem && newSpeakerName.trim() && newSpeakerRole) {
      const speakerData = {
        name: newSpeakerName.trim(),
        role: newSpeakerRole,
      };
      // If Custom role, include custom rules
      if (newSpeakerRole === 'Custom') {
        speakerData.rules = customRules;
      }
      // Update in place so the speaker keeps their position in the agenda
      updateAgendaItem(editItem.id, speakerData);
      setEditItem(null);
      setNewSpeakerName('');
      setNewSpeakerRole(defaultRole);
      setCustomRules({ ...DEFAULT_CUSTOM_RULES });
      setShowAddModal(false);
    }
  };

  const handlePickRole = (item, role) => {
    if (!role) return;
    updateAgendaItem(item.id, { name: item.name, role });
    trackEvent('agenda_role_picked', { is_custom: !(role in DEFAULT_ROLE_RULES) });
  };

  const handleDelete = (id) => {
    setDeleteItemId(id);
    setShowDeleteConfirm(true);
  };

  const handleConfirmDelete = () => {
    if (deleteItemId) {
      removeFromAgenda(deleteItemId);
    }
    setShowDeleteConfirm(false);
    setDeleteItemId(null);
  };

  const handleClearAll = () => {
    setShowClearAllConfirm(true);
  };

  const handleConfirmClearAll = () => {
    clearAllAgenda();
    setShowClearAllConfirm(false);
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

  // Get explanation text for each role
  const getRoleExplanation = (role) => {
    const rules = roleRules[role] || DEFAULT_ROLE_RULES[role] || DEFAULT_ROLE_RULES['Standard Speech'];
    return `Green: ${formatTimeReadable(rules.green)}, Yellow: ${formatTimeReadable(rules.yellow)}, Red: ${formatTimeReadable(rules.red)}`;
  };

  const handleCustomRuleChange = (field, value) => {
    setCustomRules(prev => ({ ...prev, [field]: value }));
  };

  const handleSpeakerClick = (item) => {
    // Without a role there are no rules to time with; the Live tab would quietly
    // fall back to the default role. Ask instead.
    if (needsRole(item)) {
      showToast(`Pick a role for ${item.name} first`, 'warning');
      return;
    }
    loadSpeakerFromAgenda(item.id);
    // Track speaker loaded from agenda
    trackEvent('speaker_loaded_from_agenda', {
      speaker_name: item.name || 'Unnamed',
      role: item.role
    });
    if (onSwitchToLive) {
      onSwitchToLive();
    }
  };

  return {
    agenda,
    activeSpeakerId,
    roleOptions,
    defaultRole,
    needsRole,
    needsRoleCount,
    agendaToCreate,
    agendaCreate,
    openAgendaCreate,
    showForkConfirm,
    settleFork,
    showImportModal,
    importFlow,
    openImport,
    closeImport,
    showUpgrade,
    setShowUpgrade,
    showAddModal,
    setShowAddModal,
    editItem,
    setEditItem,
    newSpeakerName,
    setNewSpeakerName,
    newSpeakerRole,
    setNewSpeakerRole,
    customRules,
    setCustomRules,
    timeInputMode,
    setTimeInputMode,
    showDeleteConfirm,
    setShowDeleteConfirm,
    setDeleteItemId,
    showClearAllConfirm,
    setShowClearAllConfirm,
    sensors,
    handleDragEnd,
    handleAdd,
    handleEdit,
    handleUpdate,
    handlePickRole,
    handleDelete,
    handleConfirmDelete,
    handleClearAll,
    handleConfirmClearAll,
    getRoleExplanation,
    handleCustomRuleChange,
    handleSpeakerClick,
  };
}
