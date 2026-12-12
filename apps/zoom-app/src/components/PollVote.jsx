import { useEffect, useRef, useState } from 'react';
import { Vote } from 'lucide-react';
import { categoryTitle, loadPollDraft } from '@toastmaster-timer/shared';
import { readAppContext } from '../utils/zoomSdk';
import { getSessionToken } from '../utils/zoomIdentity';

/**
 * Voting in a poll someone opened in this meeting (#80, AC-14). Any plan,
 * guests included: running a poll is Pro, voting never is.
 *
 * "Invite everyone" carries no data, so the invited app finds the poll itself:
 * it sends Zoom's encrypted app context and the Worker answers with the open
 * poll for that meeting, and whether the signed-in account opened it. The vote
 * goes back with the same context, which is what keys it to the voter's Zoom
 * account (or, for a guest, to this device). Outside Zoom there is no context;
 * the Worker still decides.
 */

const DEVICE_STORAGE_KEY = 'toastmaster_poll_device';
// The last poll this device was shown as a voter, so its winners can still be
// shown once it closes (the meeting's lookup only finds an open poll).
const LAST_POLL_STORAGE_KEY = 'toastmaster_poll_last';
// Closed polls whose winners this device has already shown, so the banner stops.
const SEEN_STORAGE_KEY = 'toastmaster_poll_results_seen';
const OUTCOME_INTERVAL_MS = 5000;
const BANNER_INTERVAL_MS = 15000;

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode: the results are still shown this session.
  }
}
const lastPoll = {
  get: () => {
    const value = readJson(LAST_POLL_STORAGE_KEY, null);
    return value?.id && Array.isArray(value.ballot?.categories) ? value : null;
  },
  set: (poll) => writeJson(LAST_POLL_STORAGE_KEY, { id: poll.id, ballot: poll.ballot, context: poll.context ?? null }),
};
const seen = {
  has: (id) => readJson(SEEN_STORAGE_KEY, []).includes(id),
  add: (id) => writeJson(SEEN_STORAGE_KEY, [...readJson(SEEN_STORAGE_KEY, []).filter((v) => v !== id), id].slice(-20)),
};

/**
 * What the poll's visibility lets a voter see (worker/poll-room.js `outcome`):
 * `{status, visibility, categories?: [{role, label?, candidates, counts?, winners?}]}`,
 * or null.
 */
export async function fetchOutcome(id) {
  try {
    const response = await fetch(`/api/polls/${id}/outcome`);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** A closed poll this device voted in (or saw) whose winners it has not shown yet. */
async function unseenResults() {
  const last = lastPoll.get();
  if (!last || seen.has(last.id)) return null;
  const outcome = await fetchOutcome(last.id);
  const hasWinners = outcome?.status === 'closed' && outcome.categories?.some((c) => Array.isArray(c.winners));
  return hasWinners ? { ...last, outcome } : null;
}

// Polls this device has voted in, so the banner stops asking. Local only: the
// Worker is what refuses a second vote.
const VOTED_STORAGE_KEY = 'toastmaster_poll_voted';
const voted = {
  has: (id) => {
    try {
      return JSON.parse(localStorage.getItem(VOTED_STORAGE_KEY) ?? '[]').includes(id);
    } catch {
      return false;
    }
  },
  add: (id) => {
    try {
      // The last few only: a poll lives a day at most.
      const ids = JSON.parse(localStorage.getItem(VOTED_STORAGE_KEY) ?? '[]').filter((v) => v !== id);
      localStorage.setItem(VOTED_STORAGE_KEY, JSON.stringify([...ids, id].slice(-20)));
    } catch {
      // Private mode: the banner may ask again; the Worker still refuses a repeat.
    }
  },
};

/** A random token for this device, kept so one device is one guest vote. */
function deviceToken() {
  try {
    let token = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (!token) {
      token = globalThis.crypto?.randomUUID?.() ?? `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(DEVICE_STORAGE_KEY, token);
    }
    return token;
  } catch {
    return null;
  }
}

/**
 * The poll open in this meeting, as the Worker sees it, or null.
 *
 * `mine` is the Worker's answer to "did this account open it?", read from the
 * session, so it holds on a device that has lost its own copy of the poll
 * (another device, a cleared report, a storage write the embedded browser
 * refused). The owner also gets the link and visibility, to pick the running
 * poll back up.
 *
 * @returns {Promise<{id: string, ballot: Object, context: string|null, mine: boolean,
 *   url: string|null, visibility: string|null}|null>}
 */
export async function lookupCurrentPoll() {
  const context = await readAppContext();
  const token = getSessionToken();
  try {
    const response = await fetch('/api/polls/current', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ context }),
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!body?.id || !Array.isArray(body.ballot?.categories)) return null;
    return {
      id: body.id,
      ballot: body.ballot,
      context,
      mine: body.mine === true,
      url: typeof body.url === 'string' ? body.url : null,
      visibility: typeof body.visibility === 'string' ? body.visibility : null,
    };
  } catch {
    return null;
  }
}

/**
 * The poll open in this meeting that this account did not open, or null.
 * The Worker says whose it is; this device's copy of its own poll is only the
 * fallback for a moment with no session yet.
 *
 * @returns {Promise<{id: string, ballot: Object, context: string|null}|null>}
 */
export async function findCurrentPoll() {
  const current = await lookupCurrentPoll();
  if (!current || current.mine || current.id === loadPollDraft()?.poll?.id) return null;
  const found = { id: current.id, ballot: current.ballot, context: current.context };
  lastPoll.set(found);
  return found;
}

/**
 * Above the tabs: "Vote now" while a poll is open and this device has not
 * voted, then "The poll results are in" once a poll it voted in closes with
 * its winners shared. Checks again every 15 seconds.
 */
export function PollVoteBanner({ onOpen }) {
  const [state, setState] = useState(null); // {kind: 'vote'|'results', id}

  useEffect(() => {
    let live = true;
    const check = async () => {
      const found = await findCurrentPoll();
      if (!live) return;
      if (found && !voted.has(found.id)) {
        setState({ kind: 'vote', id: found.id });
        return;
      }
      const results = found ? null : await unseenResults();
      if (live) setState(results ? { kind: 'results', id: results.id } : null);
    };
    check();
    const timer = setInterval(check, BANNER_INTERVAL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  if (!state) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700"
    >
      <Vote className="h-4 w-4" aria-hidden="true" />
      {state.kind === 'vote' ? 'A poll is open in this meeting. Vote now' : 'The poll results are in. See the winners'}
    </button>
  );
}

/** Live counts or the winners, whichever the poll shares with voters. */
function Outcome({ outcome }) {
  if (!outcome || outcome.visibility === 'private') return null;
  const closed = outcome.status === 'closed';
  if (!outcome.categories) {
    return closed ? null : <p className="text-sm text-gray-600">The winners show here when the poll closes.</p>;
  }
  return (
    <div className="space-y-2" data-testid="poll-outcome">
      <h3 className="text-sm font-semibold text-gray-900">{closed ? 'Winners' : 'Live results'}</h3>
      {outcome.categories.map((category, i) => (
        <div key={i}>
          <p className="text-xs text-gray-600">{categoryTitle(category)}</p>
          {Array.isArray(category.winners) ? (
            <p className="text-sm font-semibold text-gray-900">{category.winners.length ? category.winners.join(', ') : 'No votes'}</p>
          ) : (
            <ul className="text-sm text-gray-700">
              {category.candidates.map((name, j) => (
                <li key={j}>{name}: {Number(category.counts?.[j] ?? 0)}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

const ERRORS = {
  409: 'You already voted in this poll.',
  403: 'This poll belongs to another meeting.',
  404: 'This poll has closed.',
  410: 'This poll has closed.',
};

export default function PollVote() {
  const [poll, setPoll] = useState(null);
  const [choices, setChoices] = useState({});
  const [phase, setPhase] = useState('voting'); // voting | sending | done
  const [error, setError] = useState(null);
  const [outcome, setOutcome] = useState(null);
  // What the check below needs to see without restarting its timer.
  const shown = useRef({ id: null, phase: 'voting' });
  shown.current = { id: poll?.id ?? null, phase };

  // The meeting's open poll, on mount and every 15 seconds after, as the
  // banner checks off this tab (#196): a voter who stays here after one poll
  // closes gets the next ballot. The poll on show stays as it is, ballot,
  // "voted" or winners, until another one opens; a vote being sent finishes first.
  useEffect(() => {
    let live = true;
    const check = async () => {
      const found = await findCurrentPoll();
      if (!live) return;
      if (found) {
        if (found.id === shown.current.id || shown.current.phase === 'sending') return;
        setPoll(found);
        setChoices({});
        setError(null);
        setOutcome(null);
        setPhase(voted.has(found.id) ? 'done' : 'voting');
        return;
      }
      if (shown.current.id) return;
      // No poll open: the last one may have closed with its winners shared.
      const results = await unseenResults();
      if (!live || !results || shown.current.id) return;
      setPoll(results);
      setOutcome(results.outcome);
      setPhase('done');
    };
    check();
    const timer = setInterval(check, BANNER_INTERVAL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  // After voting: follow what the poll shares (live counts, then the winners).
  useEffect(() => {
    if (!poll?.id || phase !== 'done') return undefined;
    let live = true;
    let timer = null;
    const read = async () => {
      const next = await fetchOutcome(poll.id);
      if (!live || !next) return;
      setOutcome(next);
      if (next.status === 'closed' || next.visibility === 'private') {
        clearInterval(timer);
        if (next.status === 'closed' && next.categories) seen.add(poll.id);
      }
    };
    read();
    timer = setInterval(read, OUTCOME_INTERVAL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [poll?.id, phase]);

  if (!poll) return null;

  const submit = async () => {
    setPhase('sending');
    setError(null);
    let status = 0;
    try {
      const response = await fetch(`/api/polls/${poll.id}/votes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choices, context: poll.context, device: deviceToken() }),
      });
      status = response.status;
    } catch {
      status = 0;
    }
    if (status >= 200 && status < 300) {
      voted.add(poll.id);
      setPhase('done');
      return;
    }
    if (status === 409) voted.add(poll.id);
    setError(ERRORS[status] ?? 'Could not send your vote. Try again.');
    setPhase('voting');
  };

  return (
    <section aria-label="Vote" className="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-3">
      <h2 className="text-sm font-semibold text-gray-900">
        {outcome?.status === 'closed' ? 'This meeting\'s poll' : 'Vote in this meeting\'s poll'}
      </h2>
      {phase === 'done' ? (
        <>
          {outcome?.status !== 'closed' && <p className="text-sm text-gray-700">Thanks, your vote is in.</p>}
          <Outcome outcome={outcome} />
        </>
      ) : (
        <>
          {poll.ballot.categories.map((category, i) =>
            category.candidates?.length ? (
              <fieldset key={i} className="space-y-1">
                <legend className="text-sm font-medium text-gray-800">{categoryTitle(category)}</legend>
                {category.candidates.map((name, j) => (
                  <label key={j} className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="radio"
                      name={`poll-${poll.id}-${i}`}
                      checked={choices[i] === j}
                      onChange={() => setChoices((prev) => ({ ...prev, [i]: j }))}
                    />
                    {name}
                  </label>
                ))}
              </fieldset>
            ) : null
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            type="button"
            onClick={submit}
            disabled={phase === 'sending' || Object.keys(choices).length === 0}
            className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
          >
            Submit vote
          </button>
        </>
      )}
    </section>
  );
}
