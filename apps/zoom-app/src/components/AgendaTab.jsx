import { memo, lazy, Suspense } from 'react';
import { Plus, Upload, X, Edit2, Trash2, GripVertical, Check, AlertTriangle } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AGENDA_FILE_ACCEPT, DEFAULT_CUSTOM_RULES, saveTimeInputMode } from '@toastmaster-timer/shared';
import AgendaImportPanel from '@toastmaster-timer/ui/AgendaImport';
import CreateRolesPanel, { CreateRolesOffer } from '@toastmaster-timer/ui/CreateRolesPanel';
import TimeInput, { TimeInputModeToggle } from './TimeInput';
import { useAgendaEditor } from '../hooks/useAgendaEditor';

const UpgradeModal = lazy(() => import('./UpgradeModal'));

function SortableItem({ item, isActive, isCompleted, needsRole, roleOptions, onPickRole, onEdit, onDelete, onClick }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={onClick}
      data-needs-role={needsRole || undefined}
      className={`
        flex items-center gap-3 p-3 border-b border-gray-200 cursor-pointer
        transition-colors
        ${needsRole
          ? 'bg-red-50 hover:bg-red-100 border-l-4 border-l-red-500'
          : isActive ? 'bg-blue-50' : 'bg-white hover:bg-gray-50'}
      `}
    >
      {isCompleted ? (
        <div className="flex-shrink-0 w-6 h-6 rounded-full bg-green-500 flex items-center justify-center">
          <Check className="h-4 w-4 text-white" />
        </div>
      ) : (
        <div
          {...attributes}
          {...listeners}
          data-ph-capture-attribute-control="agenda-reorder"
          className="flex-shrink-0 cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600"
        >
          <GripVertical className="h-5 w-5" />
        </div>
      )}
      
      <div className="flex-1 min-w-0">
        <div data-ph-capture-attribute-control="agenda-load-speaker" className="font-medium text-gray-900">{item.name}</div>
        {needsRole ? (
          <>
            <div data-ph-capture-attribute-control="agenda-load-speaker" className="text-sm text-red-700 flex items-start gap-1">
              <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
              {item.role ? `(${item.role}) is not one of your roles` : 'No role given'}
            </div>
            <select
              data-ph-capture-attribute-control="agenda-pick-role"
              aria-label={`Pick a role for ${item.name}`}
              value=""
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onPickRole(item, e.target.value)}
              className="mt-1 w-full px-2 py-1 text-sm border border-red-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-red-400"
            >
              <option value="" disabled>Pick a role…</option>
              {roleOptions.map((role) => (
                <option key={role} value={role}>{role}</option>
              ))}
            </select>
          </>
        ) : (
          <div data-ph-capture-attribute-control="agenda-load-speaker" className="text-sm text-gray-500">
            ({item.role}
            {item.role === 'Short Roles' && item.originalShortRole && (
              <span className="ml-1 text-gray-400">- {item.originalShortRole}</span>
            )}
            )
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          data-ph-capture-attribute-control="agenda-edit"
          aria-label={`Edit ${item.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onEdit(item);
          }}
          className="p-1 text-gray-400 hover:text-blue-600 transition-colors"
        >
          <Edit2 className="h-4 w-4" />
        </button>
        <button
          data-ph-capture-attribute-control="agenda-delete"
          aria-label={`Delete ${item.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onDelete(item.id);
          }}
          className="p-1 text-gray-400 hover:text-red-600 transition-colors"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export default memo(function AgendaTab({ onSwitchToLive }) {
  const {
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
  } = useAgendaEditor({ onSwitchToLive });

  return (
    <div className="p-4 space-y-4">
      <div className="flex gap-2">
        <button
          data-ph-capture-attribute-control="agenda-import"
          onClick={openImport}
          className="flex-1 bg-blue-500 hover:bg-blue-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2 transition-colors"
        >
          <Upload className="h-4 w-4" />
          Import Text
        </button>
        <button
          data-ph-capture-attribute-control="agenda-add"
          onClick={() => {
            setEditItem(null);
            setNewSpeakerName('');
            setNewSpeakerRole(defaultRole);
            setCustomRules({ ...DEFAULT_CUSTOM_RULES });
            setShowAddModal(true);
          }}
          className="flex-1 bg-green-500 hover:bg-green-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2 transition-colors"
        >
          <Plus className="h-4 w-4" />
          Add Item
        </button>
        {agenda.length > 0 && (
          <button
            data-ph-capture-attribute-control="agenda-clear"
            onClick={handleClearAll}
            className="bg-red-500 hover:bg-red-600 text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2 transition-colors"
          >
            <Trash2 className="h-4 w-4" />
            Clear All
          </button>
        )}
      </div>

      {agenda.length === 0 ? (
        <div className="text-center py-8 text-gray-500">
          No speakers in agenda. Add speakers or import from text.
        </div>
      ) : (
        <>
        {needsRoleCount > 0 && (
          <div role="status" className="flex items-start gap-2 p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-800">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-2">
              <span>
                {needsRoleCount === 1 ? '1 row needs a role' : `${needsRoleCount} rows need a role`}. Nothing
                was guessed: pick one of your roles on each highlighted row.
              </span>
              {/* #241: or create the roles those rows name. */}
              <CreateRolesOffer roles={agendaToCreate} onOpen={openAgendaCreate} tone="red" />
            </div>
          </div>
        )}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={agenda.map((item) => item.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              {agenda.map((item, index) => (
                <SortableItem
                  key={item.id}
                  item={{ ...item, index: index + 1 }}
                  isActive={activeSpeakerId === item.id}
                  isCompleted={item.completed}
                  needsRole={needsRole(item)}
                  roleOptions={roleOptions}
                  onPickRole={handlePickRole}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  onClick={() => handleSpeakerClick(item)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
        </>
      )}

      {/* Import Modal: one paste box for every format (#111) */}
      {showImportModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div role="dialog" aria-label={importFlow.create.isOpen ? 'Create roles' : 'Import Speakers'} className="bg-white rounded-lg p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">{importFlow.create.isOpen ? 'Create roles' : 'Import Speakers'}</h3>
              <button
                onClick={closeImport}
                aria-label="Close import"
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <AgendaImportPanel flow={importFlow} variant="modal" accept={AGENDA_FILE_ACCEPT} onCancel={closeImport} />
          </div>
        </div>
      )}

      {/* Create these roles from the "rows need a role" banner (#241) */}
      {agendaCreate.isOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div role="dialog" aria-label="Create roles" className="bg-white rounded-lg p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">Create roles</h3>
              <button onClick={agendaCreate.close} aria-label="Close" className="text-gray-400 hover:text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <CreateRolesPanel create={agendaCreate} variant="modal" />
          </div>
        </div>
      )}

      {showUpgrade && (
        <Suspense fallback={null}>
          <UpgradeModal isOpen onClose={() => setShowUpgrade(false)} source="agenda_ai" />
        </Suspense>
      )}

      {/* Add/Edit Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-sm">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">
                {editItem ? 'Edit Speaker' : 'Add Speaker'}
              </h3>
              <button
                data-ph-capture-attribute-control="agenda-form-close"
                onClick={() => {
                  setShowAddModal(false);
                  setEditItem(null);
                  setNewSpeakerName('');
                  setNewSpeakerRole(defaultRole);
                  setCustomRules({ ...DEFAULT_CUSTOM_RULES });
                }}
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Speaker Name
                </label>
                <input
                  type="text"
                  data-ph-capture-attribute-control="agenda-form-name"
                  value={newSpeakerName}
                  onChange={(e) => setNewSpeakerName(e.target.value)}
                  placeholder="Enter speaker name"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Role
                </label>
                <select
                  data-ph-capture-attribute-control="agenda-form-role"
                  value={newSpeakerRole}
                  onChange={(e) => setNewSpeakerRole(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {!newSpeakerRole && <option value="" disabled>Pick a role…</option>}
                  {roleOptions.map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
                {newSpeakerRole && newSpeakerRole !== 'Custom' && (
                  <p className="text-xs text-gray-500 mt-1">
                    Timing rules: {getRoleExplanation(newSpeakerRole)}
                  </p>
                )}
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
                  {customRules.yellow <= customRules.green && (
                    <div className="text-xs text-red-600 mt-2">
                      Yellow must be greater than Green
                    </div>
                  )}
                  {customRules.red <= customRules.yellow && (
                    <div className="text-xs text-red-600 mt-2">
                      Red must be greater than Yellow
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="flex gap-2 mt-6">
              <button
                data-ph-capture-attribute-control="agenda-form-save"
                onClick={editItem ? handleUpdate : handleAdd}
                disabled={!newSpeakerRole}
                className="flex-1 bg-blue-500 hover:bg-blue-600 disabled:bg-blue-300 disabled:cursor-not-allowed text-white font-semibold py-2 px-4 rounded-lg transition-colors"
              >
                {editItem ? 'Update' : 'Add'}
              </button>
              <button
                data-ph-capture-attribute-control="agenda-form-cancel"
                onClick={() => {
                  setShowAddModal(false);
                  setEditItem(null);
                  setNewSpeakerName('');
                  setNewSpeakerRole(defaultRole);
                  setCustomRules({ ...DEFAULT_CUSTOM_RULES });
                }}
                className="flex-1 bg-gray-300 hover:bg-gray-400 text-gray-800 font-semibold py-2 px-4 rounded-lg transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={showDeleteConfirm}
        title="Remove Speaker"
        message="Are you sure you want to remove this speaker from the agenda?"
        confirmText="Remove"
        cancelText="Cancel"
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          setShowDeleteConfirm(false);
          setDeleteItemId(null);
        }}
      />

      {/* Creating roles on a device running the club's list: the same question as Save (#241) */}
      <ConfirmModal
        isOpen={showForkConfirm}
        title="Make your own copy?"
        message="Creating these roles makes your own copy of the club's presets and switches this device to it. The club's list stays where it is, one tap away."
        confirmText="Make my copy"
        cancelText="Cancel"
        onConfirm={() => settleFork(true)}
        onCancel={() => settleFork(false)}
        confirmButtonClass="bg-blue-500 hover:bg-blue-600"
      />

      {/* Clear All Confirmation Modal */}
      <ConfirmModal
        isOpen={showClearAllConfirm}
        title="Clear All Agendas"
        message="Are you sure you want to clear all agendas? This action cannot be undone."
        confirmText="Clear All"
        cancelText="Cancel"
        onConfirm={handleConfirmClearAll}
        onCancel={() => setShowClearAllConfirm(false)}
      />
    </div>
  );
});
