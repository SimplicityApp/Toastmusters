import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Lock, Plus, Trash2, X } from 'lucide-react';
import {
  BREAK_ROLE,
  DEFAULT_CUSTOM_RULES,
  activePollTemplate,
  ballotFromTemplate,
  canPublishPresets,
  categoryTitle,
  clubPresetsLive,
  closedPollResult,
  copyText,
  deriveMeetingId,
  getStageWinners,
  subscribeStageWinners,
  ensureForked,
  loadClub,
  loadPollDraft,
  normalizeTemplate,
  publishPollTemplate,
  recordPollResults,
  savePollDraft,
  savePollResult,
  savePollTemplate,
  setStageWinners,
} from '@toastmaster-timer/shared';
import { useTimer } from '../context/TimerContext';
import { useToast } from '../context/ToastContext';
import { POLLS_LOCK_MESSAGES, usePollsAccess } from '../hooks/usePollsAccess';
import {
  inviteAllParticipants,
  readAppContext,
  sendChatMessage,
} from '../utils/zoomSdk';
import { getSessionToken } from '../utils/zoomIdentity';
import { trackEvent } from '../utils/posthog';
import ConfirmModal from './ConfirmModal';
import PollVote, { lookupCurrentPoll } from './PollVote';

const UpgradeModal = lazy(() => import('./UpgradeModal'));

/**
 * The POLL tab (#80): Best Table Topics Speaker, Best Speaker and Best
 * Evaluator, voted on at the end of the meeting.
 *
 * Setup → open → close, all on this device. The ballot starts from the active
 * template (club, personal or default, see packages/shared/polls.js) filled
 * with this meeting's timed speakers; an edit for one meeting is kept in the
 * poll draft and never touches a template. The Worker holds the votes, so the
 * counts at Close are final. Running a poll is Pro; the vote view above the
 * setup is for everyone.
 */

const NEW_ROLE = '__new_role__';

/** Who sees a poll's results (Polly's "Results visibility"). */
const VISIBILITY_LABELS = {
  after_close: 'Everyone, once you close the poll',
  live: 'Everyone, live while voting',
  private: 'Only you',
};
const VISIBILITY_NOTES = {
  after_close: 'Voters see the winners in their app as soon as you close the poll.',
  live: 'Voters see the counts while they vote, and the winners when you close the poll.',
  private: 'Only you see the results. Share them with Show on Stage or the report.',
};
const POLL_INTERVAL_MS = 5000;

const authHeaders = () => {
  const token = getSessionToken();
  // The session alone: the Worker finds the account's club, whose plan counts too.
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
};

async function api(method, path, body) {
  try {
    const response = await fetch(path, {
      method,
      headers: authHeaders(),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

/** What goes to the Worker: names only, blanks dropped. */
const ballotToSend = (ballot) => ({
  categories: ballot.categories.map((c) => ({
    role: c.role,
    ...(c.label?.trim() ? { label: c.label.trim() } : {}),
    candidates: c.candidates.map((name) => name.trim()).filter(Boolean),
  })),
});

const templateFrom = (ballot, options) => ({
  categories: ballot.categories.map((c) => ({
    role: c.role,
    ...(c.label?.trim() ? { label: c.label.trim() } : {}),
    slots: Math.max(1, c.candidates.length),
  })),
  options,
});

// "Invite everyone" waits on Zoom's Allow prompt, which opens in the meeting
// window and can stay open for a while (#197). One invitation at a time, kept
// here rather than in the tab's state, so leaving POLL and coming back while
// the prompt is open still shows it waiting and cannot ask Zoom a second time.
let invitePending = false;
const inviteListeners = new Set();
const setInvitePending = (value) => {
  invitePending = value;
  inviteListeners.forEach((listener) => listener());
};
const subscribeInvite = (listener) => {
  inviteListeners.add(listener);
  return () => inviteListeners.delete(listener);
};
const getInvitePending = () => invitePending;

const INVITE_FALLBACK = 'Could not send the invitation. Use Zoom\'s Share button at the top of this panel, or copy the link.';
const INVITE_TIMEOUT_MESSAGE = 'Zoom didn\'t answer. If you chose Allow, the invitation went out. If not, use Zoom\'s Share button at the top of this panel, or copy the link.';

/**
 * Ask Zoom to invite everyone, then say how it went and record it once.
 * Analytics get Zoom's error code only, never its message.
 */
async function inviteEveryone(showToast) {
  if (invitePending) return;
  setInvitePending(true);
  const startedAt = Date.now();
  let outcome;
  try {
    outcome = await inviteAllParticipants();
  } catch {
    outcome = { status: 'failed', code: 'none' };
  } finally {
    setInvitePending(false);
  }
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  if (outcome?.status === 'sent') {
    showToast('Invitation sent.', 'success');
    trackEvent('poll_invite_sent', { seconds });
  } else if (outcome?.status === 'timeout') {
    showToast(INVITE_TIMEOUT_MESSAGE, 'warning', 8000);
    trackEvent('poll_invite_failed', { reason: 'timeout', seconds });
  } else if (outcome?.status === 'unavailable') {
    showToast(INVITE_FALLBACK, 'warning', 6000);
    trackEvent('poll_invite_failed', { reason: 'unavailable' });
  } else {
    showToast(INVITE_FALLBACK, 'warning', 6000);
    trackEvent('poll_invite_failed', { reason: 'error', code: outcome?.code ?? 'none', seconds });
  }
}

function PathSplit({ byPath, cat }) {
  const sum = (path) => (byPath?.[path]?.[cat] ?? []).reduce((a, b) => a + Number(b || 0), 0);
  return (
    <p className="text-xs text-gray-500">
      in Zoom {sum('zoom')} · guest {sum('guest')} · link {sum('link')}
    </p>
  );
}

export default function PollTab() {
  const { reports, roleOptions, addRoleRules } = useTimer();
  const { showToast } = useToast();
  // Running a poll needs the `polls` flag and Pro; the tab shows either way,
  // locked like Sounds, with the setup greyed out under the reason.
  const { usable, lockReason } = usePollsAccess();

  const [template] = useState(() => activePollTemplate());
  // This meeting's choices (chat post, Stage, who sees the results) are kept
  // with its draft, so reloading the app mid-meeting does not undo them. The
  // next meeting (Report → Clear) starts again from the template.
  const [options, setOptions] = useState(() => {
    const saved = loadPollDraft()?.options;
    return saved ? normalizeTemplate({ options: saved }).options : template.options;
  });
  const [draft, setDraft] = useState(
    () => loadPollDraft() ?? ballotFromTemplate(template, reports, roleOptions)
  );
  const [newRoleFor, setNewRoleFor] = useState(null);
  const [newRoleName, setNewRoleName] = useState('');
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [showForkConfirm, setShowForkConfirm] = useState(false);
  const forkResolverRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(null);
  const [closed, setClosed] = useState(null);

  const poll = draft.poll ?? null;
  const onStage = useSyncExternalStore(subscribeStageWinners, getStageWinners, getStageWinners);
  const inviting = useSyncExternalStore(subscribeInvite, getInvitePending, getInvitePending);

  // The room is gone (expired): back to setup, so the owner is never left
  // with a Close button that can only fail.
  const forgetExpired = () => {
    setDraft((current) => {
      const { poll: _gone, ...rest } = current;
      savePollDraft(rest);
      return rest;
    });
    setLive(null);
    showToast('That poll has expired. Its votes are gone; open a new one.', 'warning', 6000);
  };

  // Whose poll it is, the Worker decides from the session. This device's copy
  // of a running poll can go missing (opened on another device, a cleared
  // report, a storage write the embedded browser refused); the owner then gets
  // it back here, counts and Close included, rather than a setup screen and a
  // "Vote now" for their own poll. A poll opened in the meantime wins.
  useEffect(() => {
    if (poll?.id || !usable) return undefined;
    let alive = true;
    lookupCurrentPoll().then((current) => {
      if (!alive || !current?.mine) return;
      setDraft((now) => {
        if (now.poll?.id) return now;
        const next = {
          ...now,
          poll: {
            id: current.id,
            url: current.url,
            ballot: current.ballot,
            visibility: current.visibility ?? options.visibility,
          },
        };
        savePollDraft(next);
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [poll?.id, usable]);

  // Counts every five seconds while the poll is open and this tab is showing.
  useEffect(() => {
    if (!poll?.id) return undefined;
    let alive = true;
    const read = async () => {
      const res = await api('GET', `/api/polls/${poll.id}/results`);
      if (!alive) return;
      if (res.ok) setLive(res.body);
      else if (res.status === 404) forgetExpired();
    };
    read();
    const timer = setInterval(read, POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [poll?.id]);

  /** Every edit lands in the draft, never in a template. */
  const update = (next) => {
    setDraft(next);
    savePollDraft(next);
  };
  const changeOptions = (change) => {
    const next = { ...options, ...change };
    setOptions(next);
    setDraft((current) => {
      const saved = { ...current, options: next };
      savePollDraft(saved);
      return saved;
    });
  };
  const updateCategory = (i, change) =>
    update({ ...draft, categories: draft.categories.map((c, k) => (k === i ? { ...c, ...change } : c)) });

  const candidatesFor = (role) => ballotFromTemplate({ categories: [{ role, slots: 3 }] }, reports, []).categories[0].candidates;

  const setRole = (i, role) => {
    const category = draft.categories[i];
    // An untouched category follows its role; one with names typed in keeps them.
    const untouched = category.candidates.every((name) => !name.trim());
    updateCategory(i, { role, ...(untouched ? { candidates: candidatesFor(role) } : {}) });
  };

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

  // The same path as Edit Rules: a club device makes its own copy of the club
  // list first, or the new role would land in personal keys behind the club's.
  const addRole = async (i) => {
    const name = newRoleName.trim();
    if (!name) {
      showToast('Please enter a name for the new role.', 'error');
      return;
    }
    if (!roleOptions.includes(name)) {
      const wasClubList = clubPresetsLive();
      if (!(await ensureForked(confirmFork))) return;
      if (wasClubList) trackEvent('club_presets_forked', { surface: 'zoom', club_id: loadClub()?.club?.id ?? null });
      addRoleRules(name, { ...DEFAULT_CUSTOM_RULES });
      trackEvent('role_added', { role: name, rules: DEFAULT_CUSTOM_RULES, surface: 'polls' });
    }
    setNewRoleFor(null);
    setNewRoleName('');
    setRole(i, name);
  };

  const saveTemplate = () => {
    savePollTemplate(templateFrom(draft, options));
    showToast('Saved as your poll template.', 'success');
  };

  const publish = async () => {
    const result = await publishPollTemplate(templateFrom(draft, options), { getToken: getSessionToken });
    showToast(result.ok ? 'Published to the club.' : 'Could not publish to the club. Try again.', result.ok ? 'success' : 'error');
  };

  const openPoll = async () => {
    setBusy(true);
    const ballot = ballotToSend(draft);
    const context = await readAppContext();
    const res = await api('POST', '/api/polls', { ballot, expiryHours: options.expiryHours, visibility: options.visibility, context });
    setBusy(false);
    if (!res.ok || !res.body?.id) {
      showToast(res.status === 402 ? 'Running a poll needs Pro.' : 'Could not open the poll. Try again.', 'error');
      return;
    }
    // The ballot as the Worker stored it (names cut to length, the extra
    // candidates dropped), so the counts' indexes always match its names.
    const opened = { id: res.body.id, url: res.body.url, ballot: res.body.ballot ?? ballot, visibility: res.body.visibility ?? options.visibility };
    setStageWinners(null);
    update({ ...draft, poll: opened });
    setClosed(null);
    if (options.postToChat) {
      const posted = await sendChatMessage(`Vote for this meeting's best speakers: ${opened.url}`);
      if (!posted) showToast('Could not post the link to the chat. Use Copy link to share it.', 'warning', 6000);
    }
  };

  const copyLink = async () => {
    if (await copyText(poll.url)) showToast('Link copied.', 'success');
    else showToast('Select the link and copy it.', 'warning');
  };

  const invite = () => inviteEveryone(showToast);

  const closePoll = async () => {
    setBusy(true);
    const res = await api('POST', `/api/polls/${poll.id}/close`);
    setBusy(false);
    if (res.status === 404) {
      forgetExpired();
      return;
    }
    if (!res.ok) {
      showToast('Could not close the poll. Try again.', 'error');
      return;
    }
    // Filed under the meeting it was closed in, even when the native poll's
    // answers are archived after the meeting has ended.
    const result = {
      ...closedPollResult(poll.id, poll.ballot, res.body, Date.now(), deriveMeetingId()),
      ...(poll.zoomPoll ? { zoomPoll: true } : {}),
    };
    savePollResult(result);
    recordPollResults(result, { getToken: getSessionToken });
    // The results live on (Report tab, archive); the draft goes back to setup.
    const { poll: _done, ...rest } = draft;
    update(rest);
    setClosed(result);
    if (options.showOnStage) setStageWinners(result.categories);
  };

  const newPoll = () => {
    setClosed(null);
    setLive(null);
    setStageWinners(null);
  };

  const showOnStage = () => {
    setStageWinners(closed.categories);
    showToast('The winners are on the Stage. Switch the LIVE tab to Stage to show them.', 'success', 6000);
  };

  const hideFromStage = () => setStageWinners(null);

  const roles = (current) => [...new Set([...roleOptions.filter((r) => r !== BREAK_ROLE), current])];

  const setup = (
    <div className="space-y-4">
      {draft.categories.map((category, i) => (
        <fieldset key={i} className="rounded-lg border border-gray-200 p-3 space-y-2">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-gray-500">Category {i + 1}</legend>
          <div className="flex items-center gap-2">
            <select
              aria-label="Role"
              value={newRoleFor === i ? NEW_ROLE : category.role}
              onChange={(e) => {
                if (e.target.value === NEW_ROLE) {
                  setNewRoleFor(i);
                  setNewRoleName('');
                } else {
                  setNewRoleFor(null);
                  setRole(i, e.target.value);
                }
              }}
              className="flex-1 min-w-0 rounded border border-gray-300 px-2 py-1 text-sm"
            >
              {roles(category.role).map((role) => (
                <option key={role} value={role}>{role}</option>
              ))}
              <option value={NEW_ROLE}>New role…</option>
            </select>
            <button
              type="button"
              onClick={() => update({ ...draft, categories: draft.categories.filter((_, k) => k !== i) })}
              aria-label="Remove category"
              className="p-1 text-gray-400 hover:text-red-600"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {newRoleFor === i && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="New role name"
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                className="flex-1 min-w-0 rounded border border-gray-300 px-2 py-1 text-sm"
              />
              <button type="button" onClick={() => addRole(i)} className="px-2 py-1 rounded bg-blue-500 text-white text-sm">
                Add role
              </button>
            </div>
          )}
          <input
            type="text"
            aria-label="Label"
            placeholder={`Label (optional, e.g. Best ${category.role})`}
            value={category.label ?? ''}
            onChange={(e) => updateCategory(i, { label: e.target.value })}
            className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
          />
          {category.candidates.map((name, j) => (
            <div key={j} className="flex items-center gap-2">
              <input
                type="text"
                aria-label={`Candidate ${j + 1}`}
                placeholder="Name"
                value={name}
                onChange={(e) =>
                  updateCategory(i, { candidates: category.candidates.map((n, k) => (k === j ? e.target.value : n)) })
                }
                className="flex-1 min-w-0 rounded border border-gray-300 px-2 py-1 text-sm"
              />
              <button
                type="button"
                onClick={() => updateCategory(i, { candidates: category.candidates.filter((_, k) => k !== j) })}
                aria-label="Remove candidate"
                className="p-1 text-gray-400 hover:text-red-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => updateCategory(i, { candidates: [...category.candidates, ''] })}
            className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700"
          >
            <Plus className="h-4 w-4" /> Add candidate
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() => {
          const role = roles('Table Topics Speech')[0];
          update({ ...draft, categories: [...draft.categories, { role, candidates: candidatesFor(role) }] });
        }}
        className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700"
      >
        <Plus className="h-4 w-4" /> Add category
      </button>

      <div className="space-y-1 text-sm text-gray-700">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={options.postToChat} onChange={(e) => changeOptions({ postToChat: e.target.checked })} />
          Post the voting link in the meeting chat
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={options.showOnStage} onChange={(e) => changeOptions({ showOnStage: e.target.checked })} />
          Put the winners on the Stage when the poll closes
        </label>
        <label className="flex flex-col gap-1 pt-1">
          Who sees the results
          <select
            aria-label="Who sees the results"
            value={options.visibility ?? 'after_close'}
            onChange={(e) => changeOptions({ visibility: e.target.value })}
            className="rounded border border-gray-300 px-2 py-1 text-sm"
          >
            {Object.entries(VISIBILITY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={openPoll}
          disabled={busy || draft.categories.length === 0}
          className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
        >
          Open poll
        </button>
        <button type="button" onClick={saveTemplate} className="px-3 py-2 rounded-lg text-sm border border-gray-300 hover:bg-gray-50">
          Save as my template
        </button>
        {canPublishPresets() && (
          <button type="button" onClick={publish} className="px-3 py-2 rounded-lg text-sm border border-gray-300 hover:bg-gray-50">
            Publish to club
          </button>
        )}
      </div>
    </div>
  );

  const open = poll && (
    <div className="space-y-3">
      <label className="block text-sm text-gray-700">
        Voting link
        <input type="text" readOnly value={poll.url} className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm" onFocus={(e) => e.target.select()} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={invite} disabled={inviting} className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50">
          {inviting ? 'Waiting for Zoom…' : 'Invite everyone'}
        </button>
        <button type="button" onClick={copyLink} className="px-3 py-2 rounded-lg text-sm border border-gray-300 hover:bg-gray-50">
          Copy link
        </button>
        <button type="button" onClick={closePoll} disabled={busy} className="px-3 py-2 rounded-lg text-sm border border-gray-300 hover:bg-gray-50 disabled:opacity-50">
          Close poll
        </button>
      </div>
      {inviting && (
        <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          Zoom is asking you to allow the invitation. Look for its prompt in the meeting window and choose Allow.
        </p>
      )}
      <p className="text-xs text-gray-600" data-testid="share-hint">
        People who don&apos;t see the poll can open it from Zoom&apos;s <strong>Share</strong> button at the top of
        this panel → <strong>All participants</strong>. Anyone else can vote with the link.
      </p>
      <p className="text-xs text-gray-600">{VISIBILITY_NOTES[poll.visibility ?? options.visibility ?? 'after_close']}</p>
      {poll.ballot.categories.map((category, i) => (
        <div key={i}>
          <h3 className="text-sm font-medium text-gray-800">{categoryTitle(category)}</h3>
          <ul className="text-sm text-gray-700">
            {category.candidates.map((name, j) => (
              <li key={j}>{name}: {Number(live?.counts?.[i]?.[j] ?? 0)}</li>
            ))}
          </ul>
          <PathSplit byPath={live?.byPath} cat={i} />
        </div>
      ))}
    </div>
  );

  const reveal = closed && (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold text-gray-900">Winners</h2>
      {closed.categories.map((category, i) => (
        <div key={i}>
          <h3 className="text-sm text-gray-600">{categoryTitle(category)}</h3>
          <p className="text-base font-semibold text-gray-900">
            {category.winners.length ? category.winners.join(', ') : 'No votes'}
          </p>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {onStage ? (
          <button type="button" onClick={hideFromStage} className="px-4 py-2 rounded-lg text-sm font-medium border border-gray-300 hover:bg-gray-50">
            Hide from Stage
          </button>
        ) : (
          <button type="button" onClick={showOnStage} className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700">
            Show on Stage
          </button>
        )}
        <button type="button" onClick={newPoll} className="px-3 py-2 rounded-lg text-sm border border-gray-300 hover:bg-gray-50">
          New poll
        </button>
      </div>
    </div>
  );

  return (
    <div className="p-4 space-y-4">
      <PollVote />
      {lockReason && (
        <div className="flex items-start gap-2 text-sm text-gray-700 bg-blue-50 border border-blue-100 rounded-lg p-3" data-testid="poll-lock">
          <Lock className="h-4 w-4 mt-0.5 flex-shrink-0 text-gray-500" aria-hidden="true" />
          <span>
            {POLLS_LOCK_MESSAGES[lockReason]}
            {lockReason === 'pro' && (
              <>
                {' '}
                <button type="button" onClick={() => setShowUpgrade(true)} className="text-blue-600 hover:text-blue-700 underline">
                  Upgrade to Pro
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {/* The closed view goes when the tab does (the LIVE tab is where the
          Stage is), so the winners can always be taken down from here. */}
      {usable && onStage && !closed && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          <span>The poll winners are on the Stage.</span>
          <button type="button" onClick={hideFromStage} className="shrink-0 rounded border border-blue-300 bg-white px-2 py-1 text-sm font-medium hover:bg-blue-100">
            Hide from Stage
          </button>
        </div>
      )}
      {usable && (reveal || open || setup)}
      {/* Locked: the setup shows greyed out, so everyone can see what a poll
          is before they can run one. */}
      {lockReason && (
        <fieldset
          disabled
          data-testid="poll-setup-locked"
          data-tooltip={POLLS_LOCK_MESSAGES[lockReason]}
          className="opacity-50 cursor-not-allowed"
        >
          {setup}
        </fieldset>
      )}
      <ConfirmModal
        isOpen={showForkConfirm}
        title="Make your own copy?"
        message="Adding a role makes your own copy of the club's presets and switches this device to it. The club's list stays where it is, one tap away."
        confirmText="Make my copy"
        cancelText="Cancel"
        onConfirm={() => settleFork(true)}
        onCancel={() => settleFork(false)}
        confirmButtonClass="bg-blue-500 hover:bg-blue-600"
      />
      {showUpgrade && (
        <Suspense fallback={null}>
          <UpgradeModal isOpen onClose={() => setShowUpgrade(false)} source="polls" />
        </Suspense>
      )}
    </div>
  );
}
