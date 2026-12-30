import { useState, useCallback, useMemo, useRef, memo } from 'react';
import { useTimer } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { Plus, Upload, X, Edit2, Trash2, GripVertical, Check, AlertTriangle } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AGENDA_FILE_ACCEPT, DEFAULT_ROLE_RULES, DEFAULT_CUSTOM_RULES, loadTimeInputMode, saveTimeInputMode, agendaItemNeedsRole, agendaReadRoles, agendaReadRoleTimes, readAgendaText, readAgendaForImport, rolesToCreate, checkRolesToCreate, clubPresetsLive, ensureForked, loadClub } from '@toastmaster-timer/shared';
import AgendaImportPanel, { useAgendaImport } from '@toastmaster-timer/ui/AgendaImport';
import CreateRolesPanel, { CreateRolesOffer, useCreateRoles } from '@toastmaster-timer/ui/CreateRolesPanel';
import TimeInput, { TimeInputModeToggle } from './TimeInput';
import { useAgendaAiAccess } from '../hooks/useAgendaAi';

import { trackEvent } from '../utils/posthog';

function SortableItem({ item, isActive, isCompleted, needsRole, roleOptions, onPickRole, onEdit, onDelete, onClick }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: item.id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const tone = needsRole ? 'bg-red-50 hover:bg-red-100 border-l-4 border-l-red-500' : isActive ? 'bg-blue-50' : 'bg-white hover:bg-gray-50';
  return (
    <div ref={setNodeRef} style={style} onClick={onClick} data-needs-role={needsRole || undefined} className={`flex items-center gap-3 p-3 border-b border-gray-200 cursor-pointer transition-colors ${tone}`}>
      {isCompleted ? (
        <div className="flex-shrink-0 w-6 h-6 rounded-full bg-green-500 flex items-center justify-center"><Check className="h-4 w-4 text-white" /></div>
      ) : (
        <div {...attributes} {...listeners} data-ph-capture-attribute-control="agenda-reorder" className="flex-shrink-0 cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600"><GripVertical className="h-5 w-5" /></div>
      )}
      <div className="flex-1 min-w-0">
        <div data-ph-capture-attribute-control="agenda-load-speaker" className="font-medium text-gray-900">{item.name}</div>
        {needsRole ? (
          <>
            <div data-ph-capture-attribute-control="agenda-load-speaker" className="text-sm text-red-700 flex items-start gap-1"><AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />{item.role ? `(${item.role}) is not one of your roles` : 'No role given'}</div>
            <select data-ph-capture-attribute-control="agenda-pick-role" aria-label={`Pick a role for ${item.name}`} value="" onClick={(e) => e.stopPropagation()} onChange={(e) => onPickRole(item, e.target.value)} className="mt-1 w-full max-w-xs px-2 py-1 text-sm border border-red-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-red-400">
              <option value="" disabled>Pick a role…</option>
              {roleOptions.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </>
        ) : (
          <div data-ph-capture-attribute-control="agenda-load-speaker" className="text-sm text-gray-500">({item.role}{item.role === 'Short Roles' && item.originalShortRole && <span className="ml-1 text-gray-400">- {item.originalShortRole}</span>})</div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button data-ph-capture-attribute-control="agenda-edit" aria-label={`Edit ${item.name}`} onClick={(e) => { e.stopPropagation(); onEdit(item); }} className="p-1 text-gray-400 hover:text-blue-600"><Edit2 className="h-4 w-4" /></button>
        <button data-ph-capture-attribute-control="agenda-delete" aria-label={`Delete ${item.name}`} onClick={(e) => { e.stopPropagation(); onDelete(item.id); }} className="p-1 text-gray-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

export default memo(function AgendaTab({ onSwitchToLive }) {
  const { agenda, activeSpeakerId, addToAgenda, removeFromAgenda, reorderAgenda, updateAgendaItem, loadSpeakerFromAgenda, importBulkSpeakers, importAgendaText, importAgendaItems, clearAllAgenda, roleRules, roleOptions, addRoleRules } = useTimer();
  const { showToast } = useToast();
  // Standard Speech unless it was removed in Edit Rules; then the first listed
  // role, so the picker never shows one role while saving another.
  const defaultRole = roleOptions.includes('Standard Speech') ? 'Standard Speech' : roleOptions[0] || 'Standard Speech';
  const needsRole = (item) => agendaItemNeedsRole(item, roleOptions);
  const needsRoleCount = agenda.filter(needsRole).length;
  const [showImportModal, setShowImportModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [newSpeakerName, setNewSpeakerName] = useState('');
  const [newSpeakerRole, setNewSpeakerRole] = useState(defaultRole);
  const [customRules, setCustomRules] = useState({ ...DEFAULT_CUSTOM_RULES });
  const [timeInputMode, setTimeInputMode] = useState(loadTimeInputMode);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteItemId, setDeleteItemId] = useState(null);
  const [showClearAllConfirm, setShowClearAllConfirm] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const handleDragEnd = (event) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = agenda.findIndex((item) => item.id === active.id);
    const newIndex = agenda.findIndex((item) => item.id === over.id);
    const newOrder = arrayMove(agenda, oldIndex, newIndex);
    reorderAgenda(newOrder);
    trackEvent('agenda_reordered', { items_count: newOrder.length });
  };

  // Create these roles (#241), from the import dialog and from the "rows need
  // a role" banner, as the Zoom app's useAgendaEditor does: the roles are added
  // as Edit Rules' Save adds them, after the same question when the club's list is live.
  const [showForkConfirm, setShowForkConfirm] = useState(false);
  const forkResolverRef = useRef(null);
  const confirmFork = () => new Promise((resolve) => { forkResolverRef.current = resolve; setShowForkConfirm(true); });
  const settleFork = (confirmed) => {
    setShowForkConfirm(false);
    const resolve = forkResolverRef.current;
    forkResolverRef.current = null;
    resolve?.(confirmed);
  };
  const planRoles = useCallback((rows) => rolesToCreate(rows, roleOptions), [roleOptions]);
  const checkRoles = useCallback((rows) => checkRolesToCreate(rows, roleOptions), [roleOptions]);
  const createRoles = async (roles, { step, ...meta } = {}) => {
    const wasClubList = clubPresetsLive();
    if (!(await ensureForked(confirmFork))) return null;
    if (wasClubList) trackEvent('club_presets_forked', { surface: 'web', club_id: loadClub()?.club?.id ?? null });
    for (const { name, rules } of roles) {
      addRoleRules(name, rules);
      trackEvent('role_added', { role: name, rules, surface: 'agenda' });
    }
    trackEvent('agenda_roles_created', { ...meta, created: roles.length, step });
    return roles.map((role) => role.name);
  };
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

  // The import dialog (#111): one paste box, one reader and, for Pro, an
  // AI read or an upload. The web session is a cookie, so the read needs no token.
  const aiAccess = useAgendaAiAccess();
  const matchImport = useCallback((text, { aliases } = {}) => {
    const { ok, items, leftOut, unused } = readAgendaText(text, roleOptions, { aliases });
    // Counted the way importAgendaText will store the rows: the role the agenda names, else the role as written.
    const needs = (item) => agendaItemNeedsRole({ role: item.role ?? item.roleText ?? '' }, roleOptions);
    const unmatched = items.filter(needs).map((item) => ({ roleText: item.roleText, slotLength: item.slotLength }));
    return { recognised: ok, count: items.length, needsRole: unmatched.length, leftOut, unused, unmatched };
  }, [roleOptions]);
  // A row the Worker read has a role only when it names one of this user's roles.
  const readRowNeedsRole = useCallback((item) => !roleOptions.includes(item.role), [roleOptions]);
  const readImport = useCallback(
    (input) => readAgendaForImport({ ...input, roles: agendaReadRoles(roleOptions), roleTimes: agendaReadRoleTimes(roleOptions, roleRules) }),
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
    // In a new tab: the account page is another route, and going there in this
    // one would unmount the timer, a running speech and the pasted agenda with it.
    onUpgrade: () => { trackEvent('agenda_ai_upgrade_opened', {}); window.open('/account', '_blank', 'noopener'); },
    onDone: () => setShowImportModal(false),
    planRoles,
    checkRoles,
    createRoles,
  });
  const openImport = () => { importFlow.reset(); setShowImportModal(true); };
  const closeImport = () => { importFlow.reset(); setShowImportModal(false); };

  const handleAdd = () => {
    if (newSpeakerName.trim()) {
      const speakerData = { name: newSpeakerName.trim(), role: newSpeakerRole };
      if (newSpeakerRole === 'Custom') speakerData.rules = customRules;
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
    if (item.role === 'Custom' && item.rules) setCustomRules({ ...DEFAULT_CUSTOM_RULES, ...item.rules });
    else setCustomRules({ ...DEFAULT_CUSTOM_RULES });
    setShowAddModal(true);
  };

  const handleUpdate = () => {
    if (editItem && newSpeakerName.trim() && newSpeakerRole) {
      const speakerData = { name: newSpeakerName.trim(), role: newSpeakerRole };
      if (newSpeakerRole === 'Custom') speakerData.rules = customRules;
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
  const handleDelete = (id) => { setDeleteItemId(id); setShowDeleteConfirm(true); };
  const handleConfirmDelete = () => { if (deleteItemId) removeFromAgenda(deleteItemId); setShowDeleteConfirm(false); setDeleteItemId(null); };
  const handleClearAll = () => setShowClearAllConfirm(true);
  const handleConfirmClearAll = () => { clearAllAgenda(); setShowClearAllConfirm(false); };

  const formatTimeReadable = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins === 0) return `${secs} second${secs !== 1 ? 's' : ''}`;
    if (secs === 0) return `${mins} minute${mins !== 1 ? 's' : ''}`;
    return `${mins} min ${secs} sec`;
  };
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
    trackEvent('speaker_loaded_from_agenda', {});
    if (onSwitchToLive) onSwitchToLive();
  };

  return (
    <div className="p-4 space-y-4">
      <div className="flex gap-2">
        <button data-ph-capture-attribute-control="agenda-import" onClick={openImport} className="flex-1 bg-blue-500 hover:bg-blue-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2">
          <Upload className="h-4 w-4" /> Import Text
        </button>
        <button data-ph-capture-attribute-control="agenda-add" onClick={() => { setEditItem(null); setNewSpeakerName(''); setNewSpeakerRole(defaultRole); setCustomRules({ ...DEFAULT_CUSTOM_RULES }); setShowAddModal(true); }} className="flex-1 bg-green-500 hover:bg-green-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2">
          <Plus className="h-4 w-4" /> Add Item
        </button>
        {agenda.length > 0 && (
          <button data-ph-capture-attribute-control="agenda-clear" onClick={handleClearAll} className="bg-red-500 hover:bg-red-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2"><Trash2 className="h-4 w-4" /> Clear All</button>
        )}
      </div>

      {agenda.length === 0 ? (
        <div className="text-center py-8 text-gray-500">No speakers in agenda. Add speakers or import from text.</div>
      ) : (
        <>
        {needsRoleCount > 0 && (
          <div role="status" className="flex items-start gap-2 p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-800">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-2">
              <span>{needsRoleCount === 1 ? '1 row needs a role' : `${needsRoleCount} rows need a role`}. Nothing was guessed: pick one of your roles on each highlighted row.</span>
              <CreateRolesOffer roles={agendaToCreate} onOpen={openAgendaCreate} tone="red" />
            </div>
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={agenda.map((item) => item.id)} strategy={verticalListSortingStrategy}>
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              {agenda.map((item) => (
                <SortableItem key={item.id} item={item} isActive={activeSpeakerId === item.id} isCompleted={item.completed} needsRole={needsRole(item)} roleOptions={roleOptions} onPickRole={handlePickRole} onEdit={handleEdit} onDelete={handleDelete} onClick={() => handleSpeakerClick(item)} />
              ))}
            </div>
          </SortableContext>
        </DndContext>
        </>
      )}

      {showImportModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div role="dialog" aria-label={importFlow.create.isOpen ? 'Create roles' : 'Import Speakers'} className="bg-white rounded-lg p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">{importFlow.create.isOpen ? 'Create roles' : 'Import Speakers'}</h3>
              <button onClick={closeImport} aria-label="Close import" className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
            </div>
            <AgendaImportPanel flow={importFlow} variant="modal" accept={AGENDA_FILE_ACCEPT} onCancel={closeImport} />
          </div>
        </div>
      )}

      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-sm">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">{editItem ? 'Edit Speaker' : 'Add Speaker'}</h3>
              <button data-ph-capture-attribute-control="agenda-form-close" onClick={() => { setShowAddModal(false); setEditItem(null); setNewSpeakerName(''); setNewSpeakerRole(defaultRole); setCustomRules({ ...DEFAULT_CUSTOM_RULES }); }} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Speaker Name</label>
                <input data-ph-capture-attribute-control="agenda-form-name" type="text" value={newSpeakerName} onChange={(e) => setNewSpeakerName(e.target.value)} placeholder="Enter speaker name" className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                <select data-ph-capture-attribute-control="agenda-form-role" value={newSpeakerRole} onChange={(e) => setNewSpeakerRole(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500">
                  {!newSpeakerRole && <option value="" disabled>Pick a role…</option>}
                  {roleOptions.map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
                {newSpeakerRole && newSpeakerRole !== 'Custom' && <p className="text-xs text-gray-500 mt-1">Timing rules: {getRoleExplanation(newSpeakerRole)}</p>}
              </div>
              {newSpeakerRole === 'Custom' && (
                <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 space-y-3">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-semibold text-gray-700">Custom Timing Rules</h3>
                    <TimeInputModeToggle mode={timeInputMode} onModeChange={(m) => { saveTimeInputMode(m); setTimeInputMode(m); }} />
                  </div>
                  <div className="flex flex-col items-center gap-2">
                    <TimeInput layout="inline" label="Green" value={customRules.green} onChange={(v) => handleCustomRuleChange('green', v)} />
                    <TimeInput layout="inline" label="Yellow" value={customRules.yellow} onChange={(v) => handleCustomRuleChange('yellow', v)} />
                    <TimeInput layout="inline" label="Red" value={customRules.red} onChange={(v) => handleCustomRuleChange('red', v)} />
                    <TimeInput layout="inline" label="Grace" value={customRules.graceAfterRed ?? DEFAULT_CUSTOM_RULES.graceAfterRed} onChange={(v) => handleCustomRuleChange('graceAfterRed', v)} />
                  </div>
                  {(customRules.yellow <= customRules.green || customRules.red <= customRules.yellow) && <div className="text-xs text-red-600">Yellow &gt; Green, Red &gt; Yellow</div>}
                </div>
              )}
            </div>
            <div className="flex gap-2 mt-6">
              <button data-ph-capture-attribute-control="agenda-form-save" onClick={editItem ? handleUpdate : handleAdd} disabled={!newSpeakerRole} className="flex-1 bg-blue-500 hover:bg-blue-600 disabled:bg-blue-300 disabled:cursor-not-allowed text-white font-semibold py-2 px-4 rounded-lg">{editItem ? 'Update' : 'Add'}</button>
              <button data-ph-capture-attribute-control="agenda-form-cancel" onClick={() => { setShowAddModal(false); setEditItem(null); setNewSpeakerName(''); setNewSpeakerRole(defaultRole); setCustomRules({ ...DEFAULT_CUSTOM_RULES }); }} className="flex-1 bg-gray-300 hover:bg-gray-400 text-gray-800 font-semibold py-2 px-4 rounded-lg">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {agendaCreate.isOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div role="dialog" aria-label="Create roles" className="bg-white rounded-lg p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">Create roles</h3>
              <button onClick={agendaCreate.close} aria-label="Close" className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
            </div>
            <CreateRolesPanel create={agendaCreate} variant="modal" />
          </div>
        </div>
      )}

      <ConfirmModal isOpen={showForkConfirm} title="Make your own copy?" message="Creating these roles makes your own copy of the club's presets and switches this device to it. The club's list stays where it is, one tap away." confirmText="Make my copy" cancelText="Cancel" onConfirm={() => settleFork(true)} onCancel={() => settleFork(false)} confirmButtonClass="bg-blue-500 hover:bg-blue-600" />
      <ConfirmModal isOpen={showDeleteConfirm} title="Remove Speaker" message="Are you sure you want to remove this speaker from the agenda?" confirmText="Remove" cancelText="Cancel" onConfirm={handleConfirmDelete} onCancel={() => { setShowDeleteConfirm(false); setDeleteItemId(null); }} />
      <ConfirmModal isOpen={showClearAllConfirm} title="Clear All Agendas" message="Are you sure you want to clear all agendas? This action cannot be undone." confirmText="Clear All" cancelText="Cancel" onConfirm={handleConfirmClearAll} onCancel={() => setShowClearAllConfirm(false)} />
    </div>
  );
});
