import { useCallback, useId, useMemo, useRef, useState } from 'react';

/**
 * The body of Bulk edit roles (#241): the user's roles as text, one per line
 * in the simple format ("Ah Counter: 1:00 / 1:30 / 2:00"). Text in that format
 * is read on the device, free and with no request; any other text (a meeting
 * guide, an agenda, a timing card) and an uploaded photo or document are read
 * by AI for Pro. Either way what would change is listed for review (added,
 * changed, removed) and goes into the rules editor only when the user applies
 * it. Nothing is stored until the editor's own Save.
 *
 * A sibling of AgendaImport.jsx with the same split: `useRolesBulkEdit` holds
 * the steps, `RolesBulkEditPanel` draws them. Shared by the Zoom app's rules
 * modal, design B's rules sheet and the web app's modal, so all three read and
 * review a role list the same way and say so in the same words. This package
 * imports nothing but React (README.md): the reader, the diff, the AI read and
 * the analytics all come in as options, from packages/shared/roleListText.js,
 * packages/shared/rolesImport.js and each app.
 *
 * Stock Tailwind and inline SVG only, see README.md.
 */

/** The line that shows what the format looks like (ROLE_LIST_EXAMPLE in packages/shared). */
const ROLE_LIST_EXAMPLE = 'Ah Counter: 1:00 / 1:30 / 2:00';
const READ_FAILED = 'That could not be read.';
// rolesImport.js turns an AI read with no roles into a failure with this
// message; said here too for a host whose read answers ok with none.
const NO_ROLES = 'No roles were found in that.';

const KINDS = ['added', 'changed', 'removed'];
const SECTIONS = [
  { kind: 'added', title: 'Added', verb: 'Add' },
  { kind: 'changed', title: 'Changed', verb: 'Change' },
  { kind: 'removed', title: 'Removed', verb: 'Remove' },
];

const plural = (count) => `${count} ${count === 1 ? 'role' : 'roles'}`;
const isTime = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Seconds as the format writes them: 90 -> "1:30", 3725 -> "1:02:05". A copy
 * of formatRoleTime in packages/shared, which this package cannot import, so
 * the review shows a time exactly as the box would.
 */
function clock(seconds) {
  const total = isTime(seconds) && seconds >= 0 ? Math.round(seconds) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

const timesOf = (rules) => `${clock(rules?.green)} / ${clock(rules?.yellow)} / ${clock(rules?.red)}`;

/**
 * What the reader made of a text, or null for a box with nothing in it. The
 * reader runs on every keystroke; one that throws is taken as not knowing the
 * text, so the AI read is still offered rather than the dialog breaking.
 */
function readSafely(read, text) {
  if (!text.trim()) return null;
  try {
    const result = read(text);
    if (result) return result;
  } catch {
    // Fall through: not in the format, as far as anyone can tell.
  }
  // contentLines is unknown rather than 0, so the text is not taken for an empty box.
  return { recognised: false, contentLines: null, formatLines: 0, rows: [], errors: [] };
}

/**
 * @typedef {Object} RolesBulkEditOptions
 * @property {(text: string) => {recognised: boolean, contentLines: number, formatLines: number, rows: Object[], errors: Object[]}} read -
 *   the on-device reader (readRoleList with the editor's role names): free, no request
 * @property {(readResult: Object) => boolean} mostly - whether to point at single lines rather than
 *   say the whole text is in no known format (mostlyRoleList)
 * @property {(rows: Object[], options: {source: 'format'|'ai'}) => {added: Object[], changed: Object[], removed: Object[], unchanged: number}} diff -
 *   what the rows would change in the editor (diffRoleList over the editor's roles)
 * @property {(input: {text?: string, file?: Blob}) => Promise<Object>} readWithAi - ask the Worker (readRolesForImport);
 *   resolves `{ok: true, via: 'format', text}`, `{ok: true, via: 'ai', roles, provider}` or
 *   `{ok: false, reason, message}`, each with `input`; never rejects
 * @property {'usable'|'locked'|'hidden'} [ai] - 'locked' shows the Pro controls with an upgrade; 'hidden' shows none
 * @property {(diff: {added: Object[], changed: Object[], removed: Object[]}) => void} onApply - the ticked rows,
 *   for the editor's draft
 * @property {() => void} [onUpgrade]
 * @property {() => void} onDone - close the dialog
 * @property {(event: string, props: Object) => void} [track] - analytics; counts and kinds only, never a role name
 * @property {string} [example] - the line shown as the format's example
 */

/**
 * Bulk edit roles' steps: edit the text, wait for an AI read, review what
 * would change.
 *
 * `flow.mostly`, `flow.recognised`, `flow.ready` (in the format with no
 * errors), `flow.unrecognised` and `flow.empty` describe the text in the box.
 *
 * @param {RolesBulkEditOptions} options
 */
export function useRolesBulkEdit({
  read,
  mostly,
  diff,
  readWithAi,
  ai = 'hidden',
  onApply,
  onUpgrade,
  onDone,
  track = () => {},
  example = ROLE_LIST_EXAMPLE,
}) {
  const [text, setText] = useState('');
  const [phase, setPhase] = useState('edit'); // 'edit' | 'reading' | 'review'
  const [error, setError] = useState(null);
  const [review, setReview] = useState(null);
  const [readingLabel, setReadingLabel] = useState('');
  // A read that comes back after the dialog was closed or opened again, or
  // after a newer read started, is dropped.
  const ticket = useRef(0);

  const readResult = useMemo(() => readSafely(read, text), [text, read]);
  const errors = readResult?.errors ?? [];
  // Only blank lines and comments: nothing to read, and nothing to remove
  // every role with either.
  const empty = !readResult || readResult.contentLines === 0;
  const recognised = !empty && Boolean(readResult.recognised);
  const ready = recognised && errors.length === 0;
  const unrecognised = !empty && !recognised;
  const isMostly = unrecognised && Boolean(mostly?.(readResult));

  /** Open the dialog on `initialText`, the editor's roles in the format (AC-2). */
  const start = useCallback((initialText = '') => {
    ticket.current += 1;
    setText(typeof initialText === 'string' ? initialText : '');
    setPhase('edit');
    setError(null);
    setReview(null);
    setReadingLabel('');
  }, []);

  const reset = useCallback(() => start(''), [start]);

  const openReview = (changes, { via, input, fileName = null }) => {
    const lists = Object.fromEntries(KINDS.map((kind) => [kind, Array.isArray(changes?.[kind]) ? changes[kind] : []]));
    setReview({
      ...lists,
      unchanged: Number(changes?.unchanged) || 0,
      via,
      input,
      fileName,
      // Removing a role takes a tick (AC-7): a partial list pasted over the
      // box must not delete the rest by accident.
      ticks: {
        added: lists.added.map(() => true),
        changed: lists.changed.map(() => true),
        removed: lists.removed.map(() => false),
      },
    });
    setPhase('review');
  };

  const startRead = async (input, label, kind) => {
    const mine = (ticket.current += 1);
    setPhase('reading');
    setError(null);
    setReadingLabel(label);
    let result = null;
    try {
      result = await readWithAi(input);
    } catch {
      // `readWithAi` is meant never to reject; if it does, the dialog must not sit on "Reading…" for good.
    }
    if (mine !== ticket.current) return;

    const meta = { input: result?.input || kind, fileName: input.file?.name || null };
    // Counts and kinds only: what was read never goes to analytics.
    const report = (via, outcome, rows) =>
      track('roles_bulk_edit_read', { via, input: meta.input, provider: result?.provider ?? null, outcome, rows });

    try {
      if (result?.ok && result.via === 'format' && typeof result.text === 'string') {
        // A document already in the format: the Worker sent its text back
        // without asking a model. It goes in the box, so whatever is wrong in
        // it can be seen and fixed there.
        const own = readSafely(read, result.text);
        setText(result.text);
        report('format', 'ok', own?.rows?.length ?? 0);
        if (own?.recognised && !own.errors?.length) {
          openReview(diff(own.rows, { source: 'format' }), { ...meta, via: 'format' });
        } else {
          setPhase('edit');
        }
        return;
      }
      if (result?.ok && Array.isArray(result.roles) && result.roles.length > 0) {
        // The AI only adds and changes (diff's 'ai' source): a role it did not
        // mention is not one the user meant to remove. Grace is left to the
        // diff, which keeps a role's own.
        const rows = result.roles.map(({ name, green, yellow, red }) => ({ name, green, yellow, red, graceAfterRed: null }));
        report('ai', 'ok', rows.length);
        openReview(diff(rows, { source: 'ai' }), { ...meta, via: 'ai' });
        return;
      }
      report(result?.via === 'format' ? 'format' : 'ai', result?.ok ? 'no_roles' : result?.reason || 'error', 0);
      // A 402 has already locked the Pro controls (the entitlement store took
      // the Worker's answer), and the message says why. No dialog is opened
      // from here: on the web that would mean leaving the timer.
      setPhase('edit');
      setError(result?.ok ? NO_ROLES : result?.message || READ_FAILED);
    } catch {
      setPhase('edit');
      setError(READ_FAILED);
    }
  };

  /** Read the text with AI, whether or not it is in the format. */
  const readText = () => {
    if (!text.trim() || phase !== 'edit') return;
    if (ai !== 'usable') {
      if (ai === 'locked') onUpgrade?.();
      return;
    }
    startRead({ text }, 'Reading your text…', 'text');
  };

  /** Read an uploaded, dropped or pasted file. */
  const readFile = (file) => {
    if (!file || phase === 'reading') return;
    if (ai !== 'usable') {
      if (ai === 'locked') onUpgrade?.();
      return;
    }
    const isPhoto = String(file.type || '').startsWith('image/');
    startRead({ file }, `Reading ${file.name || (isPhoto ? 'your picture' : 'your file')}…`, isPhoto ? 'image' : 'file');
  };

  /**
   * The main button: review a text in the format right here (AC-4), or ask
   * the AI about one that is not. Lines with errors stop both: nothing is
   * applied with a line dropped (AC-5, AC-6).
   */
  const submit = () => {
    if (phase !== 'edit' || empty) return;
    if (ready) {
      try {
        const changes = diff(readResult.rows, { source: 'format' });
        track('roles_bulk_edit_read', { via: 'format', input: 'text', provider: null, outcome: 'ok', rows: readResult.rows.length });
        openReview(changes, { via: 'format', input: 'text' });
      } catch {
        setError(READ_FAILED);
      }
      return;
    }
    if (unrecognised && ai === 'usable') readText();
  };

  /** Tick or untick one row of the review. */
  const toggle = (kind, index) =>
    setReview((current) => {
      const ticks = current?.ticks?.[kind];
      if (!ticks || !(index >= 0 && index < ticks.length)) return current;
      return { ...current, ticks: { ...current.ticks, [kind]: ticks.map((on, i) => (i === index ? !on : on)) } };
    });

  /** Put the ticked rows into the editor's draft and close. With no changes at all, just close (AC-3). */
  const confirm = () => {
    if (phase !== 'review' || !review) return;
    const total = KINDS.reduce((sum, kind) => sum + review[kind].length, 0);
    if (total > 0) {
      const picked = Object.fromEntries(KINDS.map((kind) => [kind, review[kind].filter((_, i) => review.ticks[kind][i])]));
      const count = KINDS.reduce((sum, kind) => sum + picked[kind].length, 0);
      if (count === 0) return;
      onApply(picked);
      track('roles_bulk_edit_applied', {
        added: picked.added.length,
        changed: picked.changed.length,
        removed: picked.removed.length,
        unticked: total - count,
      });
    }
    reset();
    onDone?.();
  };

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
    readResult,
    review,
    readingLabel,
    ai,
    example,
    empty,
    recognised,
    ready,
    unrecognised,
    mostly: isMostly,
    start,
    reset,
    submit,
    readText,
    readFile,
    toggle,
    confirm,
    backToEdit,
    upgrade: () => onUpgrade?.(),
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
    summary: 'mb-3 mt-0 text-sm font-semibold text-gray-900',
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
    summary: 'mb-2.5 mt-0 text-[13px] font-semibold text-slate-900',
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
const AMBER_BOX = 'rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[13px] text-amber-900';

/** What the line under the text box says about the text in it. */
function statusLine(flow) {
  if (flow.empty) return 'Nothing here yet.';
  if (flow.recognised) return flow.ready ? `${plural(flow.readResult.rows.length)} in the format.` : 'Fix the highlighted lines to go on.';
  return flow.mostly ? 'Some lines are not in the format.' : "We don't recognise this format.";
}

/** "1 added · 2 changed · 9 unchanged", or "No changes" when applying would change nothing (AC-3). */
function summaryLine(review) {
  if (KINDS.every((kind) => review[kind].length === 0)) return 'No changes';
  return [
    [review.added.length, 'added'],
    [review.changed.length, 'changed'],
    [review.removed.length, 'removed'],
    [review.unchanged, 'unchanged'],
  ]
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
    .join(' · ');
}

/** A review row's times, and the note under them, by kind. */
function rowDetail(kind, row) {
  if (kind === 'added') {
    // Grace is shown for a new role: there is no earlier value to compare it with.
    const grace = isTime(row.rules?.graceAfterRed) ? ` · grace ${clock(row.rules.graceAfterRed)}` : '';
    return { times: `${timesOf(row.rules)}${grace}`, note: row.checkTimes ? 'Check the times' : null };
  }
  if (kind === 'changed') {
    // Grace only when it is part of the change; otherwise it is noise beside the three times.
    const graceChanged = row.from?.graceAfterRed !== row.to?.graceAfterRed;
    const side = (rules) => `${timesOf(rules)}${graceChanged ? ` · grace ${clock(rules?.graceAfterRed)}` : ''}`;
    return { times: `${side(row.from)} → ${side(row.to)}`, note: null };
  }
  return { times: timesOf(row.rules), note: 'Removes the role' };
}

function ReviewStep({ flow, look }) {
  const baseId = useId();
  const { review } = flow;
  const total = KINDS.reduce((sum, kind) => sum + review[kind].length, 0);
  const ticked = KINDS.reduce((sum, kind) => sum + review.ticks[kind].filter(Boolean).length, 0);
  const applyLabel = total === 0 ? 'Done' : `Apply ${ticked} ${ticked === 1 ? 'change' : 'changes'}`;

  return (
    <div data-testid="roles-bulk-review">
      <p data-testid="roles-bulk-summary" className={look.summary}>
        {summaryLine(review)}
      </p>
      {review.input === 'image' && (
        // Seen live with agenda photos: a page photographed at a slant can put a time on the row above or below its own.
        <p className={`mb-2 mt-0 ${AMBER_BOX} text-xs`}>Read from a picture: check each one.</p>
      )}
      {total > 0 && (
        <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-200">
          {SECTIONS.filter(({ kind }) => review[kind].length > 0).map(({ kind, title, verb }) => (
            <section key={kind}>
              <p
                id={`${baseId}-${kind}`}
                className="m-0 bg-gray-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-gray-500"
              >
                {title}
              </p>
              <ul aria-labelledby={`${baseId}-${kind}`} className="m-0 list-none p-0">
                {review[kind].map((row, index) => {
                  const id = `${baseId}-${kind}-${index}`;
                  const { times, note } = rowDetail(kind, row);
                  const check = kind === 'added' && row.checkTimes;
                  return (
                    <li
                      key={`${index}-${row.name}`}
                      data-kind={kind}
                      data-check-times={check || undefined}
                      className={`flex items-start gap-2 border-b border-gray-100 px-3 py-2 last:border-b-0 ${check ? 'bg-amber-50' : 'bg-white'}`}
                    >
                      <input
                        id={id}
                        type="checkbox"
                        checked={Boolean(review.ticks[kind][index])}
                        onChange={() => flow.toggle(kind, index)}
                        aria-label={`${verb} ${row.name}`}
                        className="mt-0.5 h-4 w-4 flex-shrink-0"
                      />
                      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                        <span className="block truncate text-sm font-medium text-gray-900">{row.name}</span>
                        <span className="block font-mono text-xs text-gray-500">{times}</span>
                        {note && (
                          <span className={`block text-xs ${check ? 'font-semibold text-amber-800' : 'text-gray-500'}`}>{note}</span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      <div className={look.buttons}>
        <button type="button" onClick={flow.backToEdit} className={look.secondary}>
          Back
        </button>
        <button type="button" onClick={flow.confirm} disabled={total > 0 && ticked === 0} className={look.primary}>
          {applyLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * @param {{
 *   flow: ReturnType<typeof useRolesBulkEdit>,
 *   variant?: 'modal'|'sheet',
 *   accept?: string,
 *   onCancel: () => void,
 * }} props - `accept` is the file picker's list of types. No title or chrome:
 *   each host draws its own modal or sheet around this.
 */
export default function RolesBulkEditPanel({ flow, variant = 'modal', accept, onCancel }) {
  const look = LOOKS[variant] || LOOKS.modal;
  const fileInput = useRef(null);
  const baseId = useId();

  if (flow.phase === 'review' && flow.review) return <ReviewStep flow={flow} look={look} />;

  const statusId = `${baseId}-status`;
  const problemsId = `${baseId}-problems`;
  const reading = flow.phase === 'reading';
  const aiUsable = flow.ai === 'usable';
  const aiShown = flow.ai !== 'hidden';
  const errors = flow.readResult?.errors ?? [];
  // A text that is mostly the format is fixed line by line; one in no known
  // format gets the format's example and the AI read instead.
  const showProblems = !reading && errors.length > 0 && (flow.recognised || flow.mostly);
  const showUnrecognised = !reading && flow.unrecognised && !flow.mostly;
  const askAi = flow.unrecognised && aiUsable;
  const canSubmit = !reading && (flow.ready || askAi);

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

  const cancel = (
    <button type="button" key="cancel" onClick={onCancel} className={look.secondary}>
      Cancel
    </button>
  );
  const main = (
    <button type="button" key="main" onClick={flow.submit} disabled={!canSubmit} className={look.primary}>
      {askAi && <SparkIcon className="h-4 w-4" />}
      {askAi ? 'Read with AI' : 'Review changes'}
    </button>
  );

  return (
    <div onDragOver={aiShown ? (event) => event.preventDefault() : undefined} onDrop={handleDrop}>
      <p className={look.intro}>
        One role per line: name, then green / yellow / red. Add + and a time for grace after red.{' '}
        {/* No upload control while the AI is not released, so none is mentioned. */}
        {aiShown ? 'Edit, paste over it, or upload a file.' : 'Edit it or paste over it.'} Nothing changes until you review
        and save.
      </p>
      <textarea
        aria-label="Roles as text"
        aria-describedby={showProblems ? `${statusId} ${problemsId}` : statusId}
        aria-invalid={showProblems || undefined}
        value={flow.text}
        disabled={reading}
        spellCheck={false}
        onChange={(event) => flow.setText(event.target.value)}
        onPaste={handlePaste}
        placeholder={flow.example}
        className={look.textarea}
      />
      <p id={statusId} role="status" className={`${look.status} flex items-center gap-1.5`}>
        {reading && <Spinner />}
        <span>{reading ? flow.readingLabel : statusLine(flow)}</span>
      </p>

      {flow.error && !reading && (
        <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">
          {flow.error}
        </p>
      )}

      {showProblems && (
        <ul
          id={problemsId}
          aria-label="Lines to fix"
          data-testid="roles-bulk-problems"
          className="m-0 mt-2 max-h-40 list-none overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-0"
        >
          {errors.map((problem) => (
            <li key={problem.line} data-line={problem.line} className="border-b border-red-100 px-2.5 py-1.5 text-xs text-red-800 last:border-b-0">
              <span className="block truncate font-mono">
                Line {problem.line}: {problem.text}
              </span>
              <span className="block">{problem.message}</span>
            </li>
          ))}
        </ul>
      )}

      {showUnrecognised && (
        // The format first, which always works, then what the AI can do on this plan (AC-16, AC-17).
        <div data-testid="roles-bulk-unrecognised" className={`mt-2 ${AMBER_BOX}`}>
          <p className="m-0">We don&apos;t recognise this format. Write one role per line, like:</p>
          <code className="mt-1 block font-mono text-xs">{flow.example}</code>
          {aiUsable && (
            <p className="mb-0 mt-1">
              <strong className="font-semibold">Recommended:</strong> AI reads it for you.
            </p>
          )}
          {flow.ai === 'locked' && (
            <p className="mb-0 mt-1">
              <strong className="font-semibold">With Pro,</strong> AI reads a meeting guide, agenda or timing card.{' '}
              <button type="button" onClick={flow.upgrade} className={LINK}>
                See Pro
              </button>
            </p>
          )}
        </div>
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
            A PDF, Word or Excel file, a text file, or a photo of your timing card or meeting guide, up to 5 MB. AI lists the
            roles for you to check.
          </p>
          <input
            ref={fileInput}
            type="file"
            accept={accept}
            data-testid="roles-file-input"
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
