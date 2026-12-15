import { useCallback, useId, useMemo, useRef, useState } from 'react';
import CreateRolesPanel, { CreateRolesOffer, useCreateRoles } from './CreateRolesPanel.jsx';

/**
 * The body of the import dialog (#111): one text box, read by one reader
 * whatever way the agenda is laid out. For Pro it also offers an AI read of a
 * text that reader cannot tell the rows of, and of an uploaded photo or
 * document, with the speakers found listed for review before any of them is
 * added.
 *
 * Shared by the Zoom app's import modal, design B's paste sheet and the web
 * app's modal, so all three read an agenda the same way and say so in the same
 * words. This package imports nothing but React (README.md): the reader, the
 * functions that write the agenda and the call to the Worker all come in as
 * options, from packages/shared and each app's TimerContext.
 *
 * `useAgendaImport` holds the steps; `AgendaImportPanel` draws them.
 *
 * Create these roles (#241): when rows name a role the user does not have,
 * the edit step (for a paste the reader read) and the review (for the AI's
 * read) offer to create those roles first (CreateRolesPanel.jsx). Created
 * roles are matched to their rows before anything is added; the agenda itself
 * is still added only by the import button.
 *
 * Stock Tailwind and inline SVG only, see README.md.
 */

const plural = (count) => `${count} ${count === 1 ? 'speaker' : 'speakers'}`;

const NOTHING_FOUND = { recognised: false, count: 0, needsRole: 0, leftOut: 0, unused: 0 };

/**
 * @typedef {Object} AgendaImportOptions
 * @property {(text: string, options?: {aliases: Object<string, string>}) => {recognised: boolean, count: number, needsRole: number, leftOut: number, unused?: number, unmatched?: Array<{roleText: string, slotLength?: Object}>}} match -
 *   whether the reader can tell the rows of a text, how many speakers it holds, how many of them
 *   need a role, how many rows it leaves out (roles the timer does not time), how many lines
 *   it took nothing from, and the rows that need a role (for Create these roles). `aliases` is
 *   passed once a role was created under another name than the agenda's (see readAgendaText)
 * @property {(text: string, options?: {aliases: Object<string, string>}) => {count: number, needsRole: number}} importText - add a text `match` recognised
 * @property {(text: string, options?: {aliases: Object<string, string>}) => {count: number, needsRole: number}} importLines - add every line as a speaker
 * @property {(items: Object[], meta: Object) => {count: number, needsRole: number}} importItems - add rows the Worker read
 * @property {(input: {text?: string, file?: Blob}) => Promise<Object>} read - ask the Worker; resolves
 *   `{ok: true, items, via, provider}` or `{ok: false, reason, message}`, never rejects
 * @property {(item: Object) => boolean} [itemNeedsRole] - whether a row the Worker read has no usable role
 * @property {'usable'|'locked'|'hidden'} [ai] - 'locked' shows the Pro controls with an upgrade; 'hidden' shows none
 * @property {(message: string, tone: string) => void} notify - the app's toast
 * @property {() => void} [onUpgrade]
 * @property {() => void} onDone - close the dialog
 * @property {(rows: Object[]) => Object[]} [planRoles] - rolesToCreate, bound to the user's roles;
 *   without it (and the two below) nothing offers to create roles
 * @property {(rows: Object[]) => Object} [checkRoles] - checkRolesToCreate, bound to the user's roles
 * @property {(roles: Object[], meta: Object) => Promise<string[]|null>} [createRoles] - add the roles;
 *   the names created, or null when the user cancelled
 */

/**
 * The import dialog's steps: edit the text, wait for a read, review what it found.
 *
 * @param {AgendaImportOptions} options
 */
export function useAgendaImport({
  match,
  importText,
  importLines,
  importItems,
  read,
  itemNeedsRole = () => false,
  ai = 'hidden',
  notify,
  onUpgrade,
  onDone,
  planRoles,
  checkRoles,
  createRoles,
}) {
  const [text, setText] = useState('');
  // The agenda's wording of a role created under another name, so the reader
  // reads it as that role: {written: name}. Only for a name with another roleKey.
  const [aliases, setAliases] = useState({});
  const [phase, setPhase] = useState('edit'); // 'edit' | 'reading' | 'review'
  const [error, setError] = useState(null);
  const [review, setReview] = useState(null);
  const [readingLabel, setReadingLabel] = useState('');
  // A read that comes back after the dialog was closed, or after a newer read
  // started, is dropped.
  const ticket = useRef(0);
  // The file last read, so its review can ask for the AI's reading instead.
  const lastFile = useRef(null);

  // Passed only once there is an alias, so a reader that knows of none is asked as before.
  const aliasArgs = useMemo(() => (Object.keys(aliases).length ? [{ aliases }] : []), [aliases]);
  const found = useMemo(() => (text.trim() ? match(text, ...aliasArgs) : NOTHING_FOUND), [text, match, aliasArgs]);
  // A reading with nobody in it is no better than none: the same ways out are
  // offered (the AI read, each line as a speaker), never a greyed-out end.
  const recognised = Boolean(found.recognised) && found.count > 0;
  const unrecognised = Boolean(text.trim()) && !recognised;

  // --- Create these roles -------------------------------------------------
  const offersRoles = Boolean(planRoles && checkRoles && createRoles);
  // The roles the rows name that the user does not have: the paste's rows on
  // the edit step, the read's rows on the review. A review row's index is its
  // place in the list, so a created role can be put on its rows.
  const toCreate = useMemo(() => {
    if (!offersRoles) return [];
    if (phase === 'review' && review) {
      return planRoles(review.items.map((item) => (item.needsRole ? { roleText: item.roleText, slotLength: item.slotLength } : {})));
    }
    return phase === 'edit' && recognised ? planRoles(found.unmatched ?? []) : [];
  }, [offersRoles, phase, review, recognised, found, planRoles]);

  const create = useCreateRoles({
    checkRoles: checkRoles ?? (() => ({ errors: [], roles: [], ticked: 0, ready: false })),
    createRoles: (roles, meta) => createRoles(roles, { ...meta, step: phase === 'review' ? 'review' : 'paste' }),
    notify,
    onCreated: (roles) => {
      const renamed = roles.filter((role) => role.name !== role.written);
      if (renamed.length) setAliases((current) => ({ ...current, ...Object.fromEntries(renamed.map((role) => [role.written, role.name])) }));
      // The review's rows that named a created role take it, and stop asking for one.
      setReview((current) => {
        if (!current) return current;
        const roleOfRow = new Map(roles.flatMap((role) => role.rows.map((row) => [row, role.name])));
        return {
          ...current,
          items: current.items.map((item, index) => (roleOfRow.has(index) ? { ...item, role: roleOfRow.get(index), needsRole: false } : item)),
        };
      });
    },
  });
  const openCreate = () => {
    if (toCreate.length > 0 && phase !== 'reading') create.start(toCreate);
  };

  const reset = useCallback(() => {
    ticket.current += 1;
    lastFile.current = null;
    setText('');
    setPhase('edit');
    setError(null);
    setReview(null);
    setReadingLabel('');
    setAliases({});
    create.close();
    // create.close is stable (useCallback with no deps).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = (result) => {
    const { count, needsRole } = result;
    if (needsRole > 0) notify(`Imported ${count} speaker(s). ${needsRole} need${needsRole === 1 ? 's' : ''} a role`, 'warning');
    else notify(`Imported ${count} speaker(s)`, 'success');
    reset();
    onDone();
  };

  const startRead = async (input, label, source) => {
    const mine = (ticket.current += 1);
    setPhase('reading');
    setError(null);
    setReadingLabel(label);
    let result = null;
    try {
      result = await read(input);
    } catch {
      // `read` is meant never to reject; if it does, the dialog must not sit on "Reading…" for good.
    }
    if (mine !== ticket.current) return;
    if (result?.ok && result.items?.length) {
      setReview({
        items: result.items.map((item) => ({ ...item, needsRole: itemNeedsRole(item) })),
        via: result.via,
        provider: result.provider ?? null,
        source,
        fileName: input.file?.name || null,
      });
      setPhase('review');
      return;
    }
    // A 402 has already locked the Pro controls (the entitlement store took
    // the Worker's answer), and the message says why. No dialog is opened from
    // here: on the web that would mean leaving the timer.
    setPhase('edit');
    setError(result?.message || 'That could not be read.');
  };

  /** Read the text with AI, whether or not the reader could. */
  const readText = () => {
    if (!text.trim() || phase !== 'edit') return;
    if (ai !== 'usable') {
      if (ai === 'locked') onUpgrade?.();
      return;
    }
    startRead({ text }, 'Reading your agenda…', 'paste');
  };

  /** Read an uploaded, dropped or pasted file. */
  const readFile = (file) => {
    if (!file || phase === 'reading') return;
    if (ai !== 'usable') {
      if (ai === 'locked') onUpgrade?.();
      return;
    }
    const isPhoto = String(file.type || '').startsWith('image/');
    lastFile.current = file;
    startRead({ file }, `Reading ${file.name || (isPhoto ? 'your picture' : 'your file')}…`, isPhoto ? 'photo' : 'file');
  };

  /** The file again, read by the AI this time: for when the reader's rows for it are not right. */
  const readFileWithAi = () => {
    const file = lastFile.current;
    if (!file || phase === 'reading' || ai !== 'usable') return;
    startRead({ file, forceAi: true }, `Reading ${file.name || 'your file'} with AI…`, 'file');
  };

  /** The main button: add what the reader found, or ask the AI when it found nothing. */
  const submit = () => {
    if (!text.trim() || phase !== 'edit') return;
    if (recognised) finish(importText(text, ...aliasArgs));
    else readText();
  };

  const addLines = () => {
    if (!text.trim() || phase !== 'edit') return;
    finish(importLines(text, ...aliasArgs));
  };

  const confirmReview = () => {
    if (!review?.items.length) return;
    const items = review.items.map(({ needsRole: _needsRole, ...item }) => item);
    finish(importItems(items, { via: review.via, source: review.source, provider: review.provider }));
  };

  const dropReviewItem = (index) =>
    setReview((current) => (current ? { ...current, items: current.items.filter((_, i) => i !== index) } : current));

  const backToEdit = () => {
    setReview(null);
    setPhase('edit');
  };

  return {
    text,
    setText: (value) => {
      setText(value);
      setError(null);
    },
    phase,
    error,
    review,
    readingLabel,
    found,
    recognised,
    unrecognised,
    ai,
    reset,
    submit,
    readText,
    readFile,
    readFileWithAi,
    addLines,
    confirmReview,
    dropReviewItem,
    backToEdit,
    upgrade: () => onUpgrade?.(),
    toCreate,
    create,
    openCreate,
  };
}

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
const UploadIcon = (props) => (
  <svg {...ICON} {...props}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="M17 8l-5-5-5 5" />
    <path d="M12 3v12" />
  </svg>
);
const LockIcon = (props) => (
  <svg {...ICON} {...props}>
    <rect x="3" y="11" width="18" height="11" rx="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);
const SparkIcon = (props) => (
  <svg {...ICON} {...props}>
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
    <path d="M19 15v4" />
    <path d="M17 17h4" />
  </svg>
);
const CloseIcon = (props) => (
  <svg {...ICON} {...props}>
    <path d="M18 6L6 18" />
    <path d="M6 6l12 12" />
  </svg>
);
const Spinner = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-4 w-4 animate-spin">
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

// 'modal' is today's Zoom panel and the web app; 'sheet' is design B. The
// difference is only how each look already draws a text box and its buttons.
const LOOKS = {
  modal: {
    intro: 'mb-3 text-sm text-gray-600',
    textarea:
      'h-56 w-full rounded-md border border-gray-300 p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50',
    status: 'mt-2 text-xs text-gray-500',
    buttons: 'mt-4 flex gap-2',
    primary:
      'flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-500 px-4 py-2 font-semibold text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:bg-blue-300',
    secondary:
      'flex flex-1 items-center justify-center gap-2 rounded-lg bg-gray-300 px-4 py-2 font-semibold text-gray-800 transition-colors hover:bg-gray-400',
    cancelFirst: false,
  },
  sheet: {
    intro: 'mb-2.5 mt-0 text-[13px] text-slate-600',
    textarea:
      'h-40 w-full rounded-xl border border-gray-300 p-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50',
    status: 'mb-0 mt-2 text-xs text-slate-500',
    buttons: 'mt-3 flex gap-2',
    primary:
      'flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300',
    secondary:
      'flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-900 hover:bg-slate-50',
    cancelFirst: true,
  },
};

const LINK = 'font-semibold text-blue-600 underline hover:text-blue-700';
const PRO_TAG = 'rounded bg-amber-100 px-1.5 py-px text-[10px] font-bold tracking-wide text-amber-800';

/**
 * A row's role in the review list, with the slot as the agenda worded it beside
 * it ("Standard Speech · Speech 1"), so a wrong pairing shows before it is added.
 */
function reviewRoleLine(item) {
  if (!item.role) return item.roleText || '';
  const slot = item.originalShortRole || item.roleText;
  return slot && slot !== item.role ? `${item.role} · ${slot}` : item.role;
}

/** What the line under the text box says about the text in it. */
function statusLine(flow, look) {
  const { found } = flow;
  if (!flow.text.trim()) return look === 'sheet' ? 'Nothing found yet.' : '';
  // A row whose role is not one of the user's is read all the same, and asks for one.
  const need = found.needsRole > 0 ? ` ${found.needsRole === 1 ? '1 needs' : `${found.needsRole} need`} a role: you pick it after import.` : '';
  // Rows for a role the timer does not time (the Toastmaster, the Timer) are left out, and said to be.
  const out = found.leftOut > 0 ? ` ${found.leftOut} left out: the timer does not time ${found.leftOut === 1 ? 'that role' : 'those roles'}.` : '';
  // Lines the reader took nothing from (a second name under a role, a line of notes) are said to be, never dropped quietly.
  const unused = found.unused > 0 ? ` ${found.unused} ${found.unused === 1 ? 'line' : 'lines'} not used.` : '';
  if (found.recognised && found.count > 0) return `Found ${plural(found.count)}.${need}${out}${unused}`;
  if (found.recognised && found.leftOut > 0) return `Nobody to time here.${out}${unused}`;
  return "We don't recognise this format.";
}

/**
 * @param {{
 *   flow: ReturnType<typeof useAgendaImport>,
 *   variant?: 'modal'|'sheet',
 *   accept?: string,
 *   onCancel: () => void,
 * }} props - `accept` is the file picker's list of types
 */
export default function AgendaImportPanel({ flow, variant = 'modal', accept, onCancel }) {
  const look = LOOKS[variant] || LOOKS.modal;
  const fileInput = useRef(null);
  const statusId = useId();
  const reading = flow.phase === 'reading';
  const aiUsable = flow.ai === 'usable';
  const aiShown = flow.ai !== 'hidden';

  const pickFile = () => {
    if (!aiUsable) {
      flow.upgrade();
      return;
    }
    fileInput.current?.click();
  };

  // A screenshot pasted into the box is read as a photo. Text wins when the
  // clipboard holds both: a spreadsheet copies its cells as text and a picture.
  const handlePaste = (event) => {
    if (!aiShown) return;
    const file = event.clipboardData?.files?.[0];
    if (!file || event.clipboardData.getData('text')) return;
    event.preventDefault();
    flow.readFile(file);
  };

  const handleDrop = (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!aiShown || !file) return;
    event.preventDefault();
    flow.readFile(file);
  };

  if (flow.create?.isOpen) return <CreateRolesPanel create={flow.create} variant={variant} />;

  const offer = flow.toCreate?.length > 0 && <CreateRolesOffer roles={flow.toCreate} onOpen={flow.openCreate} className="mt-2" />;

  if (flow.phase === 'review' && flow.review) {
    const { items, via, fileName, source } = flow.review;
    return (
      <div data-testid="agenda-import-review">
        <p className={look.intro}>
          {via === 'ai' ? `AI found ${plural(items.length)}` : `Found ${plural(items.length)}`}
          {fileName ? ` in ${fileName}` : ''}. Check the list, then add it. You can edit any row afterwards.
        </p>
        {source === 'photo' && (
          // Seen live: a page photographed at a slant can put a name on the row above or below its own.
          <p className="mb-2 mt-0 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
            Read from a picture: check that each name sits beside the right role.
          </p>
        )}
        <ol aria-label="Speakers found" className="m-0 max-h-64 list-none overflow-y-auto rounded-lg border border-gray-200 p-0">
          {items.map((item, index) => (
            <li
              key={`${index}-${item.name}`}
              data-needs-role={item.needsRole || undefined}
              className={`flex items-center gap-2 border-b border-gray-100 px-3 py-2 last:border-b-0 ${item.needsRole ? 'bg-red-50' : 'bg-white'}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-gray-900">{item.name}</span>
                <span className={`block text-xs ${item.needsRole ? 'text-red-700' : 'truncate text-gray-500'}`}>
                  {item.needsRole
                    ? item.roleText
                      ? `${item.roleText}: you pick the role after adding`
                      : 'No role: you pick it after adding'
                    : reviewRoleLine(item)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => flow.dropReviewItem(index)}
                aria-label={`Leave out ${item.name}`}
                className="flex-shrink-0 rounded p-1 text-gray-400 hover:text-red-600"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ol>
        {offer}
        {via !== 'ai' && source === 'file' && flow.ai === 'usable' && (
          // The reader, not the model, read this file: it gives a row a role only by the role's own name.
          <p className={`${look.status} m-0`}>
            Not what you expected?{' '}
            <button type="button" onClick={flow.readFileWithAi} className={LINK}>
              Read it with AI
            </button>
          </p>
        )}
        <div className={look.buttons}>
          <button type="button" onClick={flow.backToEdit} className={look.secondary}>
            Back
          </button>
          <button type="button" onClick={flow.confirmReview} disabled={items.length === 0} className={look.primary}>
            {items.length > 0 ? `Add ${plural(items.length)}` : 'Add speakers'}
          </button>
        </div>
      </div>
    );
  }

  const status = reading ? flow.readingLabel : statusLine(flow, variant);
  const askAi = flow.unrecognised && aiUsable;
  const canSubmit = Boolean(flow.text.trim()) && !reading && (askAi || flow.recognised);
  const mainLabel = askAi
    ? 'Read with AI'
    : variant === 'sheet'
      ? flow.found.count > 0
        ? `Add ${plural(flow.found.count)}`
        : 'Add speakers'
      : 'Import';

  const cancel = (
    <button type="button" key="cancel" onClick={onCancel} className={look.secondary}>
      Cancel
    </button>
  );
  const main = (
    <button type="button" key="main" onClick={flow.submit} disabled={!canSubmit} className={look.primary}>
      {askAi && <SparkIcon className="h-4 w-4" />}
      {mainLabel}
    </button>
  );

  return (
    <div onDragOver={aiShown ? (event) => event.preventDefault() : undefined} onDrop={handleDrop}>
      <p className={look.intro}>
        Paste your agenda: a table of roles and names, or one speaker per line with the role in brackets or after a
        dash. A role is matched by its name in your role list; any other is highlighted for you to pick.
      </p>
      <textarea
        aria-label="Agenda text"
        aria-describedby={statusId}
        value={flow.text}
        disabled={reading}
        onChange={(event) => flow.setText(event.target.value)}
        onPaste={handlePaste}
        placeholder={'Paste the agenda here…\n\nJohn Doe (Ice Breaker)\nSarah Smith (Standard Speech)'}
        className={look.textarea}
      />
      <p id={statusId} role="status" className={`${look.status} flex items-center gap-1.5`}>
        {reading && <Spinner />}
        <span>{status}</span>
      </p>

      {flow.recognised && !reading && offer}

      {flow.error && !reading && (
        <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">
          {flow.error}
        </p>
      )}

      {flow.unrecognised && !reading && (
        // The recommended way first, then the one that always works, each in a line.
        <div data-testid="agenda-import-unrecognised" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[13px] text-amber-900">
          {aiUsable && (
            <p className="m-0">
              <strong className="font-semibold">Recommended:</strong> AI finds speakers and roles.
            </p>
          )}
          {flow.ai === 'locked' && (
            <p className="m-0">
              <strong className="font-semibold">With Pro,</strong> AI finds speakers and roles.{' '}
              <button type="button" onClick={flow.upgrade} className={LINK}>
                See Pro
              </button>
            </p>
          )}
          <p className={aiShown ? 'mb-0 mt-1' : 'm-0'}>
            {aiShown && 'Or '}
            <button type="button" onClick={flow.addLines} className={LINK}>
              {aiShown ? 'add each line as a speaker' : 'Add each line as a speaker'}
            </button>
            , headings too.
          </p>
        </div>
      )}

      {flow.recognised && flow.found.unused > 0 && !reading && (
        // The lines not used may be people: they can still go in as they stand.
        <p data-testid="agenda-import-unused" className={`${look.status} m-0`}>
          Or{' '}
          <button type="button" onClick={flow.addLines} className={LINK}>
            add each line as a speaker
          </button>
          .
        </p>
      )}

      {flow.recognised && aiUsable && !reading && (
        <p className={`${look.status} m-0`}>
          Not what you expected?{' '}
          <button type="button" onClick={flow.readText} className={LINK}>
            Read it with AI
          </button>
        </p>
      )}

      <div className={look.buttons}>{look.cancelFirst ? [cancel, main] : [main, cancel]}</div>

      {aiShown && (
        <div className="mt-3 border-t border-gray-200 pt-3">
          <button
            type="button"
            onClick={pickFile}
            disabled={reading}
            aria-label={aiUsable ? 'Upload a photo or file' : 'Upload a photo or file (Pro)'}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {aiUsable ? <UploadIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4 text-gray-500" />}
            Upload a photo or file
            <span className={PRO_TAG}>PRO</span>
          </button>
          <p className="mb-0 mt-1.5 text-xs text-gray-500">
            A PDF, Word or Excel file, or a photo of the agenda, up to 5 MB. AI lists the speakers for you to check. A
            screenshot or a straight, well-lit photo reads best.
          </p>
          <input
            ref={fileInput}
            type="file"
            accept={accept}
            data-testid="agenda-file-input"
            className="hidden"
            onChange={(event) => {
              flow.readFile(event.target.files?.[0]);
              // The same file picked again must fire change again.
              event.target.value = '';
            }}
          />
        </div>
      )}
    </div>
  );
}
