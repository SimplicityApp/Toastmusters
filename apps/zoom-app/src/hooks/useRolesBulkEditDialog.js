import { useCallback, useEffect, useState } from 'react';
import {
  AGENDA_FILE_ACCEPT,
  ROLE_LIST_EXAMPLE,
  agendaReadRoles,
  diffRoleList,
  formatRoleList,
  mostlyRoleList,
  readRoleList,
  readRolesForImport,
} from '@toastmaster-timer/shared';
import { useRolesBulkEdit } from '@toastmaster-timer/ui/RolesBulkEdit';
import { trackEvent } from '../utils/posthog';
import { getSessionToken } from '../utils/zoomIdentity';
import { useRolesAiAccess } from './useRolesAi';

/** How many roles the box opened with: one line each, as formatRoleList writes them. */
const lineCount = (text) => (text ? text.trimEnd().split('\n').length : 0);

/**
 * Bulk edit roles (#241) as both rules views host it: today's modal and
 * design B's sheet. The dialog itself (packages/ui/RolesBulkEdit.jsx) reads
 * and reviews; this wires it to the rules editor's draft, the AI read, the
 * upgrade and analytics, so the two views only draw it.
 *
 * The text is read against the list on screen (`bulkRules` / `bulkOrder`), not
 * the stored one, and a confirmed review goes into the editor's draft through
 * `handleBulkApply`: nothing is stored until the editor's own Save.
 *
 * @param {ReturnType<typeof import('./useRulesEditor').useRulesEditor>} editor
 * @param {{look?: 'today'|'b', editorOpen?: boolean}} [options] - `look` names the
 *   view for analytics; `editorOpen` false closes the dialog with the editor
 * @returns {{
 *   open: boolean,
 *   openBulkEdit: () => void,
 *   closeBulkEdit: () => void,
 *   flow: ReturnType<typeof useRolesBulkEdit>,
 *   showUpgrade: boolean,
 *   closeUpgrade: () => void,
 *   accept: string,
 * }}
 */
export function useRolesBulkEditDialog(editor, { look = 'today', editorOpen = true } = {}) {
  const { bulkRules, bulkOrder, handleBulkApply } = editor;
  const [open, setOpen] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const ai = useRolesAiAccess();

  // On the device and free: the format needs no request (AC-4).
  const read = useCallback((text) => readRoleList(text, bulkOrder), [bulkOrder]);
  const diff = useCallback((rows, options) => diffRoleList(bulkRules, bulkOrder, rows, options), [bulkRules, bulkOrder]);
  // Only when the user asks (AC-19). The model is told the roles on screen so
  // it reuses their spelling; the Zoom session is the credential.
  const readWithAi = useCallback(
    (input) => readRolesForImport({ ...input, roles: agendaReadRoles(bulkOrder), getToken: getSessionToken }),
    [bulkOrder]
  );

  const flow = useRolesBulkEdit({
    read,
    mostly: mostlyRoleList,
    diff,
    readWithAi,
    ai,
    onApply: handleBulkApply,
    onUpgrade: () => {
      trackEvent('roles_ai_upgrade_opened', { surface: 'zoom' });
      setShowUpgrade(true);
    },
    onDone: () => setOpen(false),
    track: (event, props) => trackEvent(event, { surface: 'zoom', ...props }),
    example: ROLE_LIST_EXAMPLE,
  });
  const { start, reset } = flow;

  /** Open on the roles the editor lists, in its order and in the format (AC-2). */
  const openBulkEdit = () => {
    const text = formatRoleList(bulkRules, bulkOrder);
    start(text);
    setOpen(true);
    trackEvent('roles_bulk_edit_opened', { surface: 'zoom', look, roles: lineCount(text) });
  };

  const closeBulkEdit = () => {
    reset();
    setOpen(false);
  };

  // The rules view closing takes the dialog with it, so it never reopens on
  // a box left over from the last time.
  useEffect(() => {
    if (editorOpen) return;
    reset();
    setOpen(false);
    setShowUpgrade(false);
  }, [editorOpen, reset]);

  return {
    open,
    openBulkEdit,
    closeBulkEdit,
    flow,
    showUpgrade,
    closeUpgrade: () => setShowUpgrade(false),
    accept: AGENDA_FILE_ACCEPT,
  };
}
