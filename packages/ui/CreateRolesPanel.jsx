import { useCallback, useId, useMemo, useState } from 'react';

/**
 * Create these roles (#241, AC-21 to AC-26): the roles an imported agenda
 * names that the user does not have, offered for creating in one go.
 *
 * Each role is a row with a tick box, its name (editable), how many agenda
 * rows use it, and green / yellow / red. Every row starts unticked, so a role
 * is only ever created on purpose; Select all ticks them. Create stays off
 * until a row is ticked and every ticked row passes the checks Save runs.
 *
 * Shared by the import dialog (AgendaImport.jsx: today's Zoom panel, design
 * B's paste sheet and the web app's modal) and the Agenda tab's "rows need a
 * role" banner. This package imports nothing but React (README.md): which
 * roles to offer, the checks and the creating come in as options, from
 * packages/shared/agendaRoles.js and each app.
 *
 * `useCreateRoles` holds the rows; `CreateRolesPanel` draws them.
 *
 * Stock Tailwind and inline SVG only, see README.md.
 */

/**
 * @typedef {Object} CreateRolesOptions
 * @property {(rows: Object[]) => {errors: Array<{field: string, message: string}|null>, roles: Object[], ticked: number, ready: boolean}} checkRoles -
 *   checkRolesToCreate, bound to the user's roles
 * @property {(roles: Object[], meta: Object) => Promise<string[]|null>} createRoles - add the roles;
 *   the names created, or null when the user cancelled (the club list's fork confirmation)
 * @property {(roles: Object[]) => void} [onCreated] - after they are added: match the rows to them
 * @property {(message: string, tone: string) => void} [notify] - the app's toast
 */

/** @param {CreateRolesOptions} options */
export function useCreateRoles({ checkRoles, createRoles, onCreated, notify }) {
  // null while closed; the rows on screen, as edited, while open.
  const [rows, setRows] = useState(null);
  // The rows as offered, to count what the user changed (analytics only).
  const [offered, setOffered] = useState([]);
  const [busy, setBusy] = useState(false);

  const check = useMemo(() => (rows ? checkRoles(rows) : null), [rows, checkRoles]);
  const allTicked = Boolean(rows?.length) && rows.every((row) => row.ticked);

  const start = useCallback((list) => {
    const fresh = (list ?? []).map((row) => ({ ...row, ticked: false }));
    setRows(fresh);
    setOffered(fresh);
    setBusy(false);
  }, []);

  const close = useCallback(() => {
    setRows(null);
    setOffered([]);
    setBusy(false);
  }, []);

  const setRow = (index, patch) => setRows((current) => current && current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const selectAll = () => setRows((current) => current && current.map((row) => ({ ...row, ticked: !allTicked })));

  const confirm = async () => {
    if (!rows || !check?.ready || busy) return;
    const ticked = rows.map((row, i) => [row, offered[i]]).filter(([row]) => row.ticked);
    const meta = {
      offered: rows.length,
      ticked: check.ticked,
      names_edited: ticked.filter(([row, was]) => row.name.trim() !== was?.name).length,
      times_edited: ticked.filter(([row, was]) => ['green', 'yellow', 'red'].some((key) => String(row[key]).trim() !== was?.[key])).length,
    };
    setBusy(true);
    let created = null;
    try {
      created = await createRoles(check.roles, meta);
    } catch {
      created = null;
    }
    setBusy(false);
    // Cancelled (the club list's fork confirmation): the panel stays exactly as it was.
    if (!created) return;
    onCreated?.(check.roles);
    notify?.(created.length === 1 ? `Created ${created[0]}` : `Created ${created.length} roles: ${created.join(', ')}`, 'success');
    close();
  };

  return { isOpen: rows !== null, rows: rows ?? [], check, busy, allTicked, start, close, setRow, selectAll, confirm };
}

/**
 * The line that offers the panel, from a review or a banner: which roles the
 * agenda names that the user does not have.
 *
 * @param {Array<{written: string}>} roles
 */
export function missingRolesLine(roles) {
  const names = roles.map((role) => role.written);
  const listed = names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return { lead: names.length === 1 ? "1 role isn't in your list:" : `${names.length} roles aren't in your list:`, names: `${listed}.` };
}

/** The button that opens the panel. */
export const createRolesLabel = (count) => (count === 1 ? 'Create this role' : `Create these roles (${count})`);

const ICON = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

/** Drawn rather than imported: this package has no icon library (README.md). */
export const PlusIcon = (props) => (
  <svg {...ICON} {...props}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

// 'modal' is today's Zoom panel and the web app; 'sheet' is design B. As in
// AgendaImport.jsx, the difference is only how each look draws its buttons.
const LOOKS = {
  modal: {
    intro: 'mb-2.5 mt-0 text-sm text-gray-600',
    buttons: 'mt-4 flex gap-2',
    primary:
      'flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-500 px-4 py-2 font-semibold text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:bg-blue-300',
    secondary:
      'flex flex-1 items-center justify-center gap-2 rounded-lg bg-gray-300 px-4 py-2 font-semibold text-gray-800 transition-colors hover:bg-gray-400',
    cancelFirst: false,
  },
  sheet: {
    intro: 'mb-2.5 mt-0 text-[13px] text-slate-600',
    buttons: 'mt-3 flex gap-2',
    primary:
      'flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300',
    secondary:
      'flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-900 hover:bg-slate-50',
    cancelFirst: true,
  },
};

const FIELD = 'h-8 rounded-md border bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const TIMES = [
  ['green', 'Green', 'bg-green-500'],
  ['yellow', 'Yellow', 'bg-yellow-500'],
  ['red', 'Red', 'bg-red-500'],
];

/**
 * @param {{
 *   create: ReturnType<typeof useCreateRoles>,
 *   variant?: 'modal'|'sheet',
 * }} props
 */
export default function CreateRolesPanel({ create, variant = 'modal' }) {
  const look = LOOKS[variant] || LOOKS.modal;
  const baseId = useId();
  const { rows, check } = create;
  const ticked = check?.ticked ?? 0;
  const label = ticked === 0 ? 'Create roles' : ticked === 1 ? 'Create 1 role' : `Create ${ticked} roles`;

  const back = (
    <button type="button" key="back" onClick={create.close} className={look.secondary}>
      Back
    </button>
  );
  const main = (
    <button type="button" key="create" onClick={create.confirm} disabled={!check?.ready || create.busy} className={look.primary}>
      {label}
    </button>
  );

  return (
    <div data-testid="create-roles-panel">
      <p className={look.intro}>
        These roles are in the agenda but not in your list. Tick each one to create; roles left unticked stay
        highlighted for you to pick.
      </p>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs text-gray-500">{`${ticked} of ${rows.length} ticked`}</span>
        <button type="button" onClick={create.selectAll} className="py-1 text-[13px] font-semibold text-blue-600 underline hover:text-blue-700">
          {create.allTicked ? 'Clear all' : 'Select all'}
        </button>
      </div>
      <ul aria-label="Roles to create" className="m-0 max-h-96 list-none overflow-y-auto rounded-lg border border-gray-200 p-0">
        {rows.map((row, index) => {
          const error = check?.errors[index] ?? null;
          const noLength = !row.from;
          const id = `${baseId}-${index}`;
          const noteId = `${id}-note`;
          return (
            <li
              key={row.key}
              data-testid="create-role-row"
              data-ticked={row.ticked || undefined}
              className={`flex gap-2.5 border-b border-gray-100 px-3 py-2.5 last:border-b-0 ${error ? 'bg-red-50' : noLength ? 'bg-amber-50' : 'bg-white'}`}
            >
              <input
                id={id}
                type="checkbox"
                checked={row.ticked}
                onChange={() => create.setRow(index, { ticked: !row.ticked })}
                aria-label={`Create ${row.written}`}
                className="mt-2 h-4 w-4 flex-shrink-0"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <div className="flex min-w-0 flex-[1_1_170px] items-center gap-2">
                    <input
                      type="text"
                      value={row.name}
                      onChange={(event) => create.setRow(index, { name: event.target.value })}
                      aria-label={`Name for ${row.written}`}
                      aria-invalid={error?.field === 'name' || undefined}
                      aria-describedby={noteId}
                      className={`${FIELD} min-w-0 flex-1 px-2 text-sm font-medium ${error?.field === 'name' ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    <span className="flex-shrink-0 text-xs text-gray-500">{row.uses === 1 ? '1 row' : `${row.uses} rows`}</span>
                  </div>
                  <div className="flex gap-1.5">
                    {TIMES.map(([key, word, dot]) => (
                      <label key={key} className="flex items-center gap-1">
                        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${dot}`} />
                        <input
                          type="text"
                          value={row[key]}
                          onChange={(event) => create.setRow(index, { [key]: event.target.value })}
                          aria-label={`${word} for ${row.written}`}
                          aria-invalid={error?.field === 'times' || undefined}
                          className={`${FIELD} w-[52px] text-center font-mono text-[13px] ${error?.field === 'times' ? 'border-red-400' : 'border-gray-300'}`}
                        />
                      </label>
                    ))}
                  </div>
                </div>
                <p id={noteId} className={`m-0 text-xs ${noLength ? 'font-semibold text-amber-800' : 'text-gray-500'}`}>
                  {noLength ? 'Check the times: the agenda gives no length' : `From the agenda: ${row.from}`}
                </p>
                {error && <p className="m-0 text-xs font-semibold text-red-700">{error.message}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mb-0 mt-2 text-xs text-gray-500">They join your Roles &amp; timing rules, where you can change them any time.</p>
      <div className={look.buttons}>{look.cancelFirst ? [back, main] : [main, back]}</div>
    </div>
  );
}

/**
 * What offers the panel: in the import dialog, a box naming the roles the
 * agenda has that the user does not, with the button; on the Agenda tab, the
 * button alone, inside the "rows need a role" banner (`tone="red"`).
 *
 * @param {{roles: Array<{written: string}>, onOpen: () => void, tone?: 'blue'|'red', className?: string}} props
 */
export function CreateRolesOffer({ roles, onOpen, tone = 'blue', className = '' }) {
  if (!roles?.length) return null;
  const red = tone === 'red';
  const button = (
    <button
      type="button"
      onClick={onOpen}
      className={`flex h-9 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-semibold ${
        red ? 'border-red-300 text-red-700 hover:bg-red-50' : 'border-blue-300 text-blue-700 hover:bg-blue-100'
      }`}
    >
      <PlusIcon className="h-4 w-4" />
      {createRolesLabel(roles.length)}
    </button>
  );
  if (red) return <div className={`flex ${className}`}>{button}</div>;
  const { lead, names } = missingRolesLine(roles);
  return (
    <div data-testid="create-roles-offer" className={`flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50 p-2.5 ${className}`}>
      <p className="m-0 text-[13px] text-blue-900">
        <strong className="font-semibold">{lead}</strong> {names}
      </p>
      {button}
    </div>
  );
}
