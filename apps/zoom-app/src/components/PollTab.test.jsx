import '@testing-library/jest-dom';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import { trackEvent } from '../utils/posthog';
import * as zoomSdk from '../utils/zoomSdk';
import {
  CLUB_STORAGE_KEY,
  CLUB_PRESETS_STORAGE_KEY,
  PRESET_SOURCE_STORAGE_KEY,
  DEFAULT_CUSTOM_RULES,
  clearPollMeeting,
  getStageWinners,
  loadRoleRules,
  onLocalWrite,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';

/**
 * The POLL tab (#80): set up a ballot from this meeting's timed speakers, open
 * it, watch it, close it and reveal the winners; and, on any plan, vote in a
 * poll someone else opened in this meeting.
 *
 * The UI contract these tests hold (accessible names, so markup is free):
 *  - each category is a `group` holding a `Role` select (its options are
 *    roleOptions plus "New role…"), candidate text boxes named "Candidate …",
 *    "Add candidate", "Remove candidate" and "Remove category"; "Add category"
 *    sits below them;
 *  - "New role…" reveals a "New role name" box and an "Add role" button;
 *  - "Save as my template", "Publish to club" (admin or editor only),
 *    "Open poll"; once open: the link, "Copy link", "Invite everyone",
 *    "Close poll" and (host, polls_zoom) "Create as Zoom poll"; once closed:
 *    the winners and "Show on Stage";
 *  - a free plan sees "Upgrade to Pro" instead of the setup;
 *  - a poll found through POST /api/polls/current shows its ballot as radio
 *    buttons named by candidate and a "Submit vote" button.
 *
 * Zoom is reached only through utils/zoomSdk: readAppContext(),
 * readZoomUserSummary() → {status, role}, readMeetingContext() → {meetingID},
 * sendChatMessage(text) → true/false, inviteAllParticipants() → {status:
 * 'sent'|'failed'|'timeout'|'unavailable', code?} once Zoom answers its Allow
 * prompt, requestZoomAuthorizeCode() → {status, code, codeVerifier}.
 */

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom. Anything not named here is a no-op mock.
vi.mock('../utils/zoomSdk', () => {
  const named = {
    applyOverlay: vi.fn(),
    removeOverlay: vi.fn(),
    getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
    isOverlayActive: vi.fn(() => false),
    getOverlayMode: vi.fn(() => 'card'),
    isVideoOverlayMode: vi.fn(() => false),
    setOverlayTimeLabel: vi.fn(),
    OVERLAY_MODE_CARD: 'card',
    openExternalUrl: vi.fn(async () => true),
    isApiAvailable: vi.fn(() => true),
    readAppContext: vi.fn(async () => 'ctx-owner'),
    readZoomUserSummary: vi.fn(async () => ({ status: 'authorized', role: 'host' })),
    readMeetingContext: vi.fn(async () => ({ meetingID: '123456789', meetingTopic: 'Downtown Speakers' })),
    sendChatMessage: vi.fn(async () => true),
    inviteAllParticipants: vi.fn(async () => ({ status: 'sent' })),
    requestZoomAuthorizeCode: vi.fn(async () => ({ status: 'code', code: 'auth-code', codeVerifier: 'ver-1' })),
  };
  return new Proxy(named, {
    get: (target, prop) => {
      if (prop in target || typeof prop !== 'string' || prop === 'then' || prop === '__esModule') return target[prop];
      target[prop] = vi.fn();
      return target[prop];
    },
    has: (target, prop) => prop in target || typeof prop === 'string',
  });
});
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  getSessionToken: vi.fn(() => 'session-token'),
  resolveZoomIdentity: vi.fn(async () => ({ identified: true, uid: 'owner-uid' })),
  resetZoomIdentityForTests: vi.fn(),
}));

// Loaded after the mocks; a variable keeps the bundler from refusing the file
// before the component exists, so each test fails on its own assertion.
const POLL_TAB_MODULE = './PollTab';
let PollTab = null;
beforeAll(async () => {
  PollTab = (await import(/* @vite-ignore */ POLL_TAB_MODULE).catch(() => null))?.default ?? null;
});

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };
const FREE = { plan: 'free', status: null, entitled: false, source: 'none' };
const POLL_ID = 'ABCDEFGHJKMNPQRS';
const VOTE_URL = `https://www.timer-dev.simple-tech.app/vote/${POLL_ID}`;
const DEFAULT_ROLES = ['Table Topics Speech', 'Standard Speech', 'Table Topics Evaluation'];

const report = (name, role, finishedAt) => ({ speechId: `${name}-${finishedAt}`, name, role, duration: '1:30', color: 'green', comments: '', disqualified: false, finishedAt });
const REPORTS = [
  report('Bob', 'Table Topics Speech', 1_000),
  report('Alice', 'Standard Speech', 2_000),
  report('Carol', 'Table Topics Speech', 3_000),
  report('Bob', 'Table Topics Speech', 4_000),
  report('Frank', 'Table Topics Evaluation', 5_000),
];

// ---------------------------------------------------------------------------
// The Worker, at the fetch boundary

let routes;
let calls;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function installFetch() {
  calls = [];
  routes = {};
  global.fetch = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method ?? input?.method ?? 'GET').toUpperCase();
    const path = new URL(url, 'https://zoom.timer-dev.simple-tech.app').pathname;
    const body = typeof init.body === 'string' ? init.body : null;
    calls.push({ method, path, body: body ? JSON.parse(body) : null, headers: init.headers ?? {} });
    const handler = routes[`${method} ${path}`];
    return handler ? handler(body ? JSON.parse(body) : null) : json({ error: 'not_found' }, 404);
  });
}

const callsTo = (method, path) => calls.filter((c) => c.method === method && (path instanceof RegExp ? path.test(c.path) : c.path === path));

// ---------------------------------------------------------------------------

function joinClub({ role = null, entitled = true } = {}) {
  localStorage.setItem(
    CLUB_STORAGE_KEY,
    JSON.stringify({
      uid: 'member-uid',
      lastRefreshAt: Date.now(),
      ver: 3,
      club: { id: 'club-1', name: 'Downtown Speakers' },
      kit: null,
      badge: null,
      timezone: null,
      role,
      plan: entitled ? 'pro' : 'free',
      entitled,
      status: entitled ? 'active' : 'canceled',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      source: 'club',
    })
  );
  localStorage.setItem(
    CLUB_PRESETS_STORAGE_KEY,
    JSON.stringify({ rules: { 'Contest Speech': { green: 111, yellow: 222, red: 333, graceAfterRed: 30 } }, order: ['Contest Speech'], hiddenBuiltins: [], publishedBy: 'buyer-uid', publishedAt: 1 })
  );
  resetClubForTests();
}

function renderTab() {
  expect(PollTab, 'components/PollTab.jsx has a default export').toBeTypeOf('function');
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <TimerProvider>
        <PollTab />
      </TimerProvider>
    </ToastProvider>
  );
  return user;
}

/** Every category on screen: a group with a Role select in it. */
const categories = () =>
  screen.getAllByRole('group').filter((group) => within(group).queryByRole('combobox', { name: /role/i }));
const roleOf = (group) => within(group).getByRole('combobox', { name: /role/i });
const candidatesOf = (group) => within(group).queryAllByRole('textbox', { name: /candidate/i });
const valuesOf = (group) => candidatesOf(group).map((input) => input.value);

async function setupReady() {
  await waitFor(() => expect(categories().length).toBeGreaterThan(0));
}

function savePersonalTemplate(options = {}) {
  localStorage.setItem(
    'toastmaster_poll_template',
    JSON.stringify({
      categories: DEFAULT_ROLES.map((role) => ({ role, slots: 3 })),
      options: { postToChat: true, showOnStage: true, expiryHours: 24, ...options },
    })
  );
}

function routeOpen() {
  routes[`POST /api/polls`] = () => json({ id: POLL_ID, url: VOTE_URL }, 201);
  routes[`GET /api/polls/${POLL_ID}/results`] = () =>
    json({ status: 'open', counts: [[1, 1], [2], [0]], byPath: { zoom: [[1, 0], [1], [0]], guest: [[0, 0], [0], [0]], link: [[0, 1], [1], [0]] } });
  routes[`POST /api/polls/${POLL_ID}/close`] = () =>
    json({
      counts: [[2, 2], [3], [0]],
      byPath: { zoom: [[1, 1], [2], [0]], guest: [[0, 0], [0], [0]], link: [[1, 1], [1], [0]] },
      winners: [['Bob', 'Carol'], ['Alice'], []],
    });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetClubForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
  setFlags({ pro: true, polls: true, polls_zoom: false });
  installFetch();
  zoomSdk.readAppContext.mockResolvedValue('ctx-owner');
  zoomSdk.readZoomUserSummary.mockResolvedValue({ status: 'authorized', role: 'host' });
  zoomSdk.sendChatMessage.mockResolvedValue(true);
  zoomSdk.inviteAllParticipants.mockResolvedValue({ status: 'sent' });
});

// ---------------------------------------------------------------------------

describe('on the free plan (AC-1)', () => {
  it('shows the setup locked, greyed out, and "Upgrade to Pro" opens the upgrade modal', async () => {
    setEntitlement(FREE);
    const user = renderTab();

    const [upgrade] = await screen.findAllByRole('button', { name: /upgrade to pro/i });
    expect(screen.getByTestId('poll-lock')).toHaveTextContent('Running a poll is a Pro feature. Voting is free');
    // The setup is there to see, like the Sounds controls, and none of it works.
    const locked = screen.getByTestId('poll-setup-locked');
    expect(locked).toBeDisabled();
    const roles = within(locked).getAllByRole('combobox', { name: /role/i });
    expect(roles.length).toBeGreaterThan(0);
    for (const role of roles) expect(role).toBeDisabled();
    for (const button of within(locked).queryAllByRole('button', { name: /open poll/i })) expect(button).toBeDisabled();

    await user.click(upgrade);
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith('upgrade_prompt_shown', expect.objectContaining({ source: 'polls' }))
    );
  });
});

describe('before polls are out (the polls flag off)', () => {
  it('says polls are coming soon, with the setup greyed out and no upgrade, even for Pro', async () => {
    setFlags({ pro: true, polls: false, polls_zoom: false });
    setEntitlement(PRO);
    renderTab();
    expect(await screen.findByTestId('poll-lock')).toHaveTextContent('Hold tight! Polls are coming soon.');
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
    expect(screen.getByTestId('poll-setup-locked')).toBeDisabled();
  });

  it('says the same while Pro itself is not out yet', async () => {
    setFlags({ pro: false, polls: true, polls_zoom: false });
    setEntitlement(FREE);
    renderTab();
    expect(await screen.findByTestId('poll-lock')).toHaveTextContent('Hold tight! Polls are coming soon.');
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
  });
});

describe('for Pro with polls out', () => {
  it('has no lock and a working setup', async () => {
    setEntitlement(PRO);
    renderTab();
    expect((await screen.findAllByRole('combobox', { name: /role/i }))[0]).toBeEnabled();
    expect(screen.queryByTestId('poll-lock')).toBeNull();
    expect(screen.queryByTestId('poll-setup-locked')).toBeNull();
  });
});

describe('setting up the ballot', () => {
  beforeEach(() => setEntitlement(PRO));

  // AC-2
  it('starts from Table Topics Speech, Standard Speech and Table Topics Evaluation, three empty slots each', async () => {
    renderTab();
    await setupReady();

    expect(categories().map((group) => roleOf(group).value)).toEqual(DEFAULT_ROLES);
    for (const group of categories()) expect(valuesOf(group)).toEqual(['', '', '']);
  });

  // AC-5
  it('fills each category with this meeting\'s timed speakers, deduplicated in timing order', async () => {
    localStorage.setItem('toastmaster_reports', JSON.stringify(REPORTS));
    renderTab();
    await setupReady();

    const [topics, speech, evaluation] = categories();
    expect(valuesOf(topics)).toEqual(['Bob', 'Carol']);
    expect(valuesOf(speech)).toEqual(['Alice']);
    expect(valuesOf(evaluation)).toEqual(['Frank']);
  });

  // AC-3 and AC-5
  it('adds, renames and removes candidates and categories, and offers every role including custom ones', async () => {
    localStorage.setItem('toastmaster_reports', JSON.stringify(REPORTS));
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ 'Contest Speech': { green: 111, yellow: 222, red: 333 } }));
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Contest Speech']));
    const user = renderTab();
    await setupReady();

    const topics = categories()[0];
    await user.click(within(topics).getByRole('button', { name: /add candidate/i }));
    expect(candidatesOf(topics)).toHaveLength(3);
    await user.type(candidatesOf(topics)[2], 'Dmitri');
    await user.clear(candidatesOf(topics)[0]);
    await user.type(candidatesOf(topics)[0], 'Robert');
    expect(valuesOf(topics)).toEqual(['Robert', 'Carol', 'Dmitri']);
    await user.click(within(topics).getAllByRole('button', { name: /remove candidate/i })[1]);
    expect(valuesOf(topics)).toEqual(['Robert', 'Dmitri']);

    await user.click(screen.getByRole('button', { name: /add category/i }));
    expect(categories()).toHaveLength(4);
    const added = categories()[3];
    const options = within(roleOf(added)).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining([...DEFAULT_ROLES, 'Ice Breaker', 'Contest Speech']));
    await user.selectOptions(roleOf(added), 'Contest Speech');
    expect(roleOf(categories()[3]).value).toBe('Contest Speech');

    await user.click(within(categories()[3]).getByRole('button', { name: /remove category/i }));
    expect(categories()).toHaveLength(3);
  });

  // AC-4
  it('creates a new role from the poll screen with the default custom rules', async () => {
    const user = renderTab();
    await setupReady();

    const role = roleOf(categories()[0]);
    await user.selectOptions(role, within(role).getByRole('option', { name: /new role/i }));
    await user.type(await screen.findByRole('textbox', { name: /new role name/i }), 'Humorous Speech Contest');
    await user.click(screen.getByRole('button', { name: /^add role$/i }));

    await waitFor(() => expect(loadRoleRules()?.['Humorous Speech Contest']).toEqual(DEFAULT_CUSTOM_RULES));
    expect(roleOf(categories()[0]).value).toBe('Humorous Speech Contest');
    expect(trackEvent).toHaveBeenCalledWith('role_added', expect.objectContaining({ role: 'Humorous Speech Contest' }));
  });

  it('on a club device, makes the timer\'s own copy of the club list first, as Edit Rules does', async () => {
    joinClub();
    const user = renderTab();
    await setupReady();

    const role = roleOf(categories()[0]);
    await user.selectOptions(role, within(role).getByRole('option', { name: /new role/i }));
    await user.type(await screen.findByRole('textbox', { name: /new role name/i }), 'Humorous Speech Contest');
    await user.click(screen.getByRole('button', { name: /^add role$/i }));
    await user.click(await screen.findByRole('button', { name: /make my copy/i }));

    await waitFor(() => expect(loadRoleRules()?.['Humorous Speech Contest']).toEqual(DEFAULT_CUSTOM_RULES));
    expect(loadRoleRules()['Contest Speech']).toMatchObject({ green: 111, yellow: 222, red: 333 });
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('personal');
  });

  // AC-11
  it('saves the ballot setup as a personal template through the synced store', async () => {
    const written = [];
    const stop = onLocalWrite((key) => written.push(key));
    const user = renderTab();
    await setupReady();

    await user.click(screen.getByRole('button', { name: /save as my template/i }));

    stop();
    expect(written).toContain('toastmaster_poll_template');
    const saved = JSON.parse(localStorage.getItem('toastmaster_poll_template'));
    expect(saved.categories.map((c) => c.role)).toEqual(DEFAULT_ROLES);
  });

  // AC-10
  it('lets an editor publish the setup to the club, and hides that from a member', async () => {
    joinClub({ role: 'editor' });
    routes['PUT /api/club/poll-template'] = () => json({ ver: 4, pollTemplate: {} });
    const user = renderTab();
    await setupReady();

    await user.click(screen.getByRole('button', { name: /publish to club/i }));
    await waitFor(() => expect(callsTo('PUT', '/api/club/poll-template')).toHaveLength(1));
    expect(callsTo('PUT', '/api/club/poll-template')[0].body.categories.map((c) => c.role)).toEqual(DEFAULT_ROLES);
  });

  it('shows no publish button to a plain member', async () => {
    joinClub({ role: 'member' });
    renderTab();
    await setupReady();
    expect(screen.queryByRole('button', { name: /publish to club/i })).not.toBeInTheDocument();
  });

  it('starts from the club\'s template on a club device, and an edit for one meeting changes neither template', async () => {
    joinClub({ role: 'member' });
    const clubTemplate = JSON.stringify({
      categories: [
        { role: 'Contest Speech', label: 'Best Contestant', slots: 2 },
        { role: 'Table Topics Evaluation', slots: 1 },
      ],
      options: { postToChat: true, showOnStage: false, expiryHours: 12 },
    });
    localStorage.setItem('toastmaster_club_poll_template', clubTemplate);
    const user = renderTab();
    await setupReady();

    expect(categories().map((group) => roleOf(group).value)).toEqual(['Contest Speech', 'Table Topics Evaluation']);
    expect(categories().map((group) => candidatesOf(group).length)).toEqual([2, 1]);
    await user.type(candidatesOf(categories()[0])[0], 'Zed');

    expect(localStorage.getItem('toastmaster_club_poll_template')).toBe(clubTemplate);
    expect(localStorage.getItem('toastmaster_poll_template')).toBeNull();
  });
});

describe('opening the poll', () => {
  beforeEach(() => {
    setEntitlement(PRO);
    localStorage.setItem('toastmaster_reports', JSON.stringify(REPORTS));
    routeOpen();
  });

  async function openPoll() {
    const user = renderTab();
    await setupReady();
    await user.click(screen.getByRole('button', { name: /open poll/i }));
    // As text or in a read-only box, either way on screen.
    await waitFor(() => expect(screen.queryAllByText(VOTE_URL).length + screen.queryAllByDisplayValue(VOTE_URL).length).toBeGreaterThan(0));
    return user;
  }

  // AC-12, AC-14: the owner's context ties the poll to this meeting.
  it('creates the poll with this meeting\'s names and context, then shows the link with Copy', async () => {
    savePersonalTemplate();
    await openPoll();

    const [created] = callsTo('POST', '/api/polls');
    expect(created.body.context).toBe('ctx-owner');
    expect(created.body.ballot.categories.map((c) => c.role)).toEqual(DEFAULT_ROLES);
    expect(created.body.ballot.categories[0].candidates).toEqual(['Bob', 'Carol']);
    expect(screen.getByRole('button', { name: /copy link/i })).toBeInTheDocument();
  });

  it('posts the link to the meeting chat when postToChat is on', async () => {
    savePersonalTemplate({ postToChat: true });
    await openPoll();

    await waitFor(() => expect(zoomSdk.sendChatMessage).toHaveBeenCalledTimes(1));
    expect(zoomSdk.sendChatMessage.mock.calls[0][0]).toContain(VOTE_URL);
  });

  it('leaves the chat alone when postToChat is off, and still offers Copy link', async () => {
    savePersonalTemplate({ postToChat: false });
    await openPoll();

    expect(zoomSdk.sendChatMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /copy link/i })).toBeInTheDocument();
  });

  it('falls back to Copy link with a toast when the chat post fails', async () => {
    savePersonalTemplate({ postToChat: true });
    zoomSdk.sendChatMessage.mockResolvedValue(false);
    await openPoll();

    expect(await screen.findByText((text) => /chat/i.test(text) && /copy/i.test(text))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy link/i })).toBeInTheDocument();
  });

  // AC-15; #197: Zoom answers only once the owner answers its Allow prompt.
  describe('Invite everyone (#197)', () => {
    /** An invitation Zoom has not answered yet; the test answers it. */
    function zoomPrompt() {
      let answer;
      zoomSdk.inviteAllParticipants.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      return { answer: (outcome) => answer(outcome) };
    }
    const waitingLine = () => screen.queryByText(/allow the invitation/i);
    const fallback = (text) => /could not send the invitation/i.test(text) && /share/i.test(text) && /copy the link/i.test(text);
    const eventsNamed = (name) => trackEvent.mock.calls.filter(([event]) => event === name);

    it('says it waits for Allow in Zoom, and the button cannot be pressed again until Zoom answers (AC-1, AC-2)', async () => {
      const user = await openPoll();
      const prompt = zoomPrompt();

      await user.click(screen.getByRole('button', { name: /invite everyone/i }));

      expect(await screen.findByText(/zoom is asking you to allow the invitation/i)).toBeInTheDocument();
      expect(screen.getByText(/meeting window/i)).toBeInTheDocument();
      const waiting = screen.getByRole('button', { name: /waiting for zoom/i });
      expect(waiting).toBeDisabled();
      await user.click(waiting);
      expect(zoomSdk.inviteAllParticipants).toHaveBeenCalledTimes(1);
      expect(screen.queryByText((text) => fallback(text))).toBeNull();

      prompt.answer({ status: 'sent' });

      expect(await screen.findByText('Invitation sent.')).toBeInTheDocument();
      expect(eventsNamed('poll_invite_sent')).toEqual([['poll_invite_sent', { seconds: expect.any(Number) }]]);
      expect(eventsNamed('poll_invite_failed')).toEqual([]);
      expect(waitingLine()).toBeNull();
      expect(screen.getByRole('button', { name: /invite everyone/i })).toBeEnabled();
    });

    it('shows the Share / Copy link fallback on Don\'t allow, recording only Zoom\'s code (AC-3)', async () => {
      const user = await openPoll();
      const prompt = zoomPrompt();

      await user.click(screen.getByRole('button', { name: /invite everyone/i }));
      prompt.answer({ status: 'failed', code: '10233' });

      expect(await screen.findByText((text) => fallback(text))).toBeInTheDocument();
      expect(eventsNamed('poll_invite_sent')).toEqual([]);
      expect(eventsNamed('poll_invite_failed')).toEqual([
        ['poll_invite_failed', { reason: 'error', code: '10233', seconds: expect.any(Number) }],
      ]);
      expect(screen.getByRole('button', { name: /invite everyone/i })).toBeEnabled();
    });

    it('says the invitation may have gone out when Zoom never answers', async () => {
      const user = await openPoll();
      const prompt = zoomPrompt();

      await user.click(screen.getByRole('button', { name: /invite everyone/i }));
      prompt.answer({ status: 'timeout' });

      expect(await screen.findByText((text) => /didn.t answer/i.test(text) && /if you chose allow/i.test(text) && /copy the link/i.test(text))).toBeInTheDocument();
      expect(eventsNamed('poll_invite_sent')).toEqual([]);
      expect(eventsNamed('poll_invite_failed')).toEqual([['poll_invite_failed', { reason: 'timeout', seconds: expect.any(Number) }]]);
      expect(screen.getByRole('button', { name: /invite everyone/i })).toBeEnabled();
    });

    it('shows the fallback at once when Zoom cannot send invitations (AC-4)', async () => {
      const user = await openPoll();
      zoomSdk.inviteAllParticipants.mockResolvedValueOnce({ status: 'unavailable' });

      await user.click(screen.getByRole('button', { name: /invite everyone/i }));

      expect(await screen.findByText((text) => fallback(text))).toBeInTheDocument();
      expect(eventsNamed('poll_invite_failed')).toEqual([['poll_invite_failed', { reason: 'unavailable' }]]);
      expect(eventsNamed('poll_invite_sent')).toEqual([]);
    });

    it('treats an unexpected rejection as a failure with no code', async () => {
      const user = await openPoll();
      zoomSdk.inviteAllParticipants.mockRejectedValueOnce(new Error('bridge gone'));

      await user.click(screen.getByRole('button', { name: /invite everyone/i }));

      expect(await screen.findByText((text) => fallback(text))).toBeInTheDocument();
      expect(eventsNamed('poll_invite_failed')).toEqual([
        ['poll_invite_failed', { reason: 'error', code: 'none', seconds: expect.any(Number) }],
      ]);
    });

    it('still waits after leaving the tab and coming back, and records the answer once', async () => {
      const user = await openPoll();
      const prompt = zoomPrompt();
      await user.click(screen.getByRole('button', { name: /invite everyone/i }));
      await screen.findByText(/zoom is asking you to allow the invitation/i);

      cleanup();
      renderTab();

      expect(await screen.findByText(/zoom is asking you to allow the invitation/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /waiting for zoom/i })).toBeDisabled();

      prompt.answer({ status: 'sent' });

      await waitFor(() => expect(screen.getByRole('button', { name: /invite everyone/i })).toBeEnabled());
      expect(zoomSdk.inviteAllParticipants).toHaveBeenCalledTimes(1);
      expect(eventsNamed('poll_invite_sent')).toHaveLength(1);
    });
  });

  // AC-8, AC-9
  it('closes, reveals every winner (ties included, "No votes" for an empty category) and keeps the results', async () => {
    const user = await openPoll();

    await user.click(screen.getByRole('button', { name: /close poll/i }));

    expect(await screen.findByRole('button', { name: /show on stage/i })).toBeInTheDocument();
    expect(callsTo('POST', `/api/polls/${POLL_ID}/close`)).toHaveLength(1);
    expect(screen.getAllByText(/Bob/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Carol/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Alice/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/No votes/i).length).toBeGreaterThan(0);

    const stored = JSON.parse(localStorage.getItem('toastmaster_poll_results'));
    const closed = stored.find((entry) => entry.pollId === POLL_ID);
    expect(closed.categories.map((c) => c.winners)).toEqual([['Bob', 'Carol'], ['Alice'], []]);
  });

  it('queues the closed results for the club archive on a club device', async () => {
    joinClub();
    const user = await openPoll();

    await user.click(screen.getByRole('button', { name: /close poll/i }));
    await screen.findByRole('button', { name: /show on stage/i });

    await waitFor(() => expect(callsTo('POST', /^\/api\/club\/meetings\/[^/]+\/polls$/)).toHaveLength(1));
    expect(callsTo('POST', /^\/api\/club\/meetings\/[^/]+\/polls$/)[0].body).toMatchObject({ pollId: POLL_ID });
  });

  // Review of #80: the owner is never left with a Close button that can only fail.
  it('goes back to setup when the poll has expired', async () => {
    const user = await openPoll();
    routes[`POST /api/polls/${POLL_ID}/close`] = () => json({ error: 'not_found' }, 404);

    await user.click(screen.getByRole('button', { name: /close poll/i }));

    expect(await screen.findByRole('button', { name: /open poll/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close poll/i })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('toastmaster_poll_draft'))?.poll).toBeUndefined();
  });

  it('takes the winners off the Stage again, and a new poll starts with none up', async () => {
    const user = await openPoll();
    await user.click(screen.getByRole('button', { name: /close poll/i }));
    await user.click(await screen.findByRole('button', { name: /show on stage/i }));
    expect(getStageWinners()).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /hide from stage/i }));
    expect(getStageWinners()).toBeNull();

    await user.click(screen.getByRole('button', { name: /show on stage/i }));
    await user.click(screen.getByRole('button', { name: /new poll/i }));
    expect(getStageWinners()).toBeNull();
  });

  // AC-13, revised after the Polly comparison: the native Zoom poll needs Zoom
  // Pro, a scheduled meeting and in-client OAuth, so the POLL tab no longer
  // offers it. Voting stays in the app and on the link, as Polly does.
  it('does not offer "Create as Zoom poll", even to the host with polls_zoom on', async () => {
    setFlags({ pro: true, polls: true, polls_zoom: true });
    await openPoll();
    expect(screen.queryByRole('button', { name: /create as zoom poll/i })).not.toBeInTheDocument();
    expect(zoomSdk.requestZoomAuthorizeCode).not.toHaveBeenCalled();
  });

  it('points at Zoom\'s Share button for people who do not see the poll', async () => {
    await openPoll();
    expect(screen.getByTestId('share-hint')).toHaveTextContent(/Share.*All participants/);
  });

  // Results visibility, as Polly's: who sees the results, sent when the poll opens.
  it('opens with "Everyone, once you close the poll" unless another choice is made', async () => {
    const user = renderTab();
    await setupReady();
    expect(screen.getByRole('combobox', { name: /who sees the results/i })).toHaveValue('after_close');

    await user.selectOptions(screen.getByRole('combobox', { name: /who sees the results/i }), 'live');
    await user.click(screen.getByRole('button', { name: /open poll/i }));
    await waitFor(() => expect(callsTo('POST', '/api/polls')).toHaveLength(1));
    expect(callsTo('POST', '/api/polls')[0].body.visibility).toBe('live');
  });

  // Seen in the real Zoom client on 2026-12-07: the chat post was unticked,
  // the app reloaded, and the box was ticked again.
  it('keeps this meeting\'s choices when the app reloads, and opens the poll with them', async () => {
    savePersonalTemplate({ postToChat: true, showOnStage: false });
    const user = renderTab();
    await setupReady();
    await user.click(screen.getByRole('checkbox', { name: /post the voting link/i }));
    await user.click(screen.getByRole('checkbox', { name: /winners on the stage/i }));
    await user.selectOptions(screen.getByRole('combobox', { name: /who sees the results/i }), 'live');
    cleanup();

    const again = renderTab();
    await setupReady();
    expect(screen.getByRole('checkbox', { name: /post the voting link/i })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /winners on the stage/i })).toBeChecked();
    expect(screen.getByRole('combobox', { name: /who sees the results/i })).toHaveValue('live');
    // A choice for this meeting, not a new template.
    expect(JSON.parse(localStorage.getItem('toastmaster_poll_template')).options).toMatchObject({ postToChat: true, showOnStage: false });

    await again.click(screen.getByRole('button', { name: /open poll/i }));
    await waitFor(() => expect(callsTo('POST', '/api/polls')).toHaveLength(1));
    expect(callsTo('POST', '/api/polls')[0].body.visibility).toBe('live');
    expect(zoomSdk.sendChatMessage).not.toHaveBeenCalled();
  });

  it('starts the next meeting from the template again once the meeting is cleared', async () => {
    savePersonalTemplate({ postToChat: true });
    const user = renderTab();
    await setupReady();
    await user.click(screen.getByRole('checkbox', { name: /post the voting link/i }));
    cleanup();
    clearPollMeeting();

    renderTab();
    await setupReady();
    expect(screen.getByRole('checkbox', { name: /post the voting link/i })).toBeChecked();
  });
});

describe('voting in a poll opened in this meeting (AC-14)', () => {
  const VOTE_ID = 'VWXYZ23456789ABC';

  beforeEach(() => {
    zoomSdk.readAppContext.mockResolvedValue('ctx-voter');
    routes['POST /api/polls/current'] = () =>
      json({ id: VOTE_ID, ballot: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] } });
    routes[`POST /api/polls/${VOTE_ID}/votes`] = () => json({ ok: true });
  });

  it('shows the ballot to a free plan, sends the vote with this app\'s context, and thanks them without any counts', async () => {
    setEntitlement(FREE);
    const user = renderTab();

    expect((await screen.findAllByText('Best Speaker')).length).toBeGreaterThan(0);
    expect(callsTo('POST', '/api/polls/current')[0].body).toMatchObject({ context: 'ctx-voter' });

    await user.click(screen.getByRole('radio', { name: 'Bob' }));
    await user.click(screen.getByRole('button', { name: /submit vote/i }));

    await waitFor(() => expect(callsTo('POST', `/api/polls/${VOTE_ID}/votes`)).toHaveLength(1));
    const { body } = callsTo('POST', `/api/polls/${VOTE_ID}/votes`)[0];
    expect(body.choices).toEqual({ 0: 1 });
    expect(body.context).toBe('ctx-voter');
    expect((await screen.findAllByText(/thanks, your vote is in/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\b\d+ votes?\b/i)).not.toBeInTheDocument();
  });

  it('after voting, shows the winners once the owner closes a poll that shares them', async () => {
    let closed = false;
    routes[`GET /api/polls/${VOTE_ID}/outcome`] = () =>
      json(
        closed
          ? { id: VOTE_ID, status: 'closed', visibility: 'after_close', categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'], winners: ['Bob'] }] }
          : { id: VOTE_ID, status: 'open', visibility: 'after_close' }
      );
    setEntitlement(FREE);
    const user = renderTab();
    await user.click(await screen.findByRole('radio', { name: 'Bob' }));
    await user.click(screen.getByRole('button', { name: /submit vote/i }));

    expect(await screen.findByText(/winners show here when the poll closes/i)).toBeInTheDocument();
    closed = true;
    await waitFor(() => expect(screen.getByTestId('poll-outcome')).toHaveTextContent(/Winners.*Best Speaker.*Bob/), { timeout: 7000 });
  }, 15000);

  it('shows live counts to voters when the poll shares them live', async () => {
    routes[`GET /api/polls/${VOTE_ID}/outcome`] = () =>
      json({ id: VOTE_ID, status: 'open', visibility: 'live', categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'], counts: [2, 3] }] });
    setEntitlement(FREE);
    const user = renderTab();
    await user.click(await screen.findByRole('radio', { name: 'Bob' }));
    await user.click(screen.getByRole('button', { name: /submit vote/i }));

    await waitFor(() => expect(screen.getByTestId('poll-outcome')).toHaveTextContent(/Live results.*Alice: 2.*Bob: 3/));
  });

  it('shows the same ballot to a Pro user who did not open the poll', async () => {
    setEntitlement(PRO);
    renderTab();
    expect((await screen.findAllByText('Best Speaker')).length).toBeGreaterThan(0);
    expect(screen.getByRole('radio', { name: 'Alice' })).toBeInTheDocument();
  });
});

// #196: the tab checks the meeting's open poll every 15 seconds, as the banner
// does off the tab, so a voter who stays here gets the next poll. Only
// setInterval is faked; the rest of the clock runs, so findBy and waitFor work.
describe('a voter who stays on the POLL tab (#196)', () => {
  const FIRST = 'VWXYZ23456789ABC';
  const NEXT = 'QRSTVWXYZ2345678';
  const BALLOTS = {
    [FIRST]: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] },
    [NEXT]: { categories: [{ role: 'Table Topics Evaluation', label: 'Best Evaluator', candidates: ['Carol', 'Dan'] }] },
  };
  let current;
  const currentCalls = () => callsTo('POST', '/api/polls/current').length;
  const nextCheck = () => vi.advanceTimersByTimeAsync(15_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'], shouldAdvanceTime: true });
    setEntitlement(FREE);
    zoomSdk.readAppContext.mockResolvedValue('ctx-voter');
    current = null;
    routes['POST /api/polls/current'] = () => (current ? json({ id: current, ballot: BALLOTS[current] }) : json({ error: 'not_found' }, 404));
    routes[`POST /api/polls/${FIRST}/votes`] = () => json({ ok: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the next poll\'s ballot in place of the last one\'s winners (AC-1)', async () => {
    // This device voted in FIRST, which has closed with its winners shared.
    localStorage.setItem('toastmaster_poll_voted', JSON.stringify([FIRST]));
    localStorage.setItem('toastmaster_poll_last', JSON.stringify({ id: FIRST, ballot: BALLOTS[FIRST], context: 'ctx-voter' }));
    routes[`GET /api/polls/${FIRST}/outcome`] = () =>
      json({ id: FIRST, status: 'closed', visibility: 'after_close', categories: [{ ...BALLOTS[FIRST].categories[0], winners: ['Bob'] }] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId('poll-outcome')).toHaveTextContent(/Winners.*Bob/));

    current = NEXT;
    await nextCheck();

    expect(await screen.findByRole('radio', { name: 'Dan' })).toBeInTheDocument();
    expect(screen.getAllByText('Best Evaluator').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('poll-outcome')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /submit vote/i })).toBeDisabled();
  });

  it('shows a poll opened after the tab, with nothing on show before (AC-2)', async () => {
    renderTab();
    await waitFor(() => expect(currentCalls()).toBe(1));
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    current = FIRST;
    await nextCheck();

    expect(await screen.findByRole('radio', { name: 'Bob' })).toBeInTheDocument();
  });

  it('leaves the "voted" view and its live counts as they are while the same poll is open (AC-3)', async () => {
    current = FIRST;
    routes[`GET /api/polls/${FIRST}/outcome`] = () =>
      json({ id: FIRST, status: 'open', visibility: 'live', categories: [{ ...BALLOTS[FIRST].categories[0], counts: [2, 3] }] });
    const user = renderTab();
    await user.click(await screen.findByRole('radio', { name: 'Bob' }));
    await user.click(screen.getByRole('button', { name: /submit vote/i }));
    await waitFor(() => expect(screen.getByTestId('poll-outcome')).toHaveTextContent(/Live results.*Alice: 2.*Bob: 3/));

    const before = currentCalls();
    await nextCheck();
    await waitFor(() => expect(currentCalls()).toBeGreaterThan(before));

    expect(screen.getByText(/thanks, your vote is in/i)).toBeInTheDocument();
    expect(screen.getByTestId('poll-outcome')).toHaveTextContent(/Alice: 2.*Bob: 3/);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(callsTo('POST', `/api/polls/${FIRST}/votes`)).toHaveLength(1);
  });

  it('keeps a half-filled ballot\'s choices while the same poll is open', async () => {
    current = FIRST;
    const user = renderTab();
    await user.click(await screen.findByRole('radio', { name: 'Bob' }));

    const before = currentCalls();
    await nextCheck();
    await waitFor(() => expect(currentCalls()).toBeGreaterThan(before));

    expect(screen.getByRole('radio', { name: 'Bob' })).toBeChecked();
    expect(screen.getByRole('button', { name: /submit vote/i })).toBeEnabled();
  });

  it('lets a vote that is being sent finish before it shows the next poll', async () => {
    current = FIRST;
    let answerVote;
    routes[`POST /api/polls/${FIRST}/votes`] = () => new Promise((resolve) => { answerVote = () => resolve(json({ ok: true })); });
    const user = renderTab();
    await user.click(await screen.findByRole('radio', { name: 'Bob' }));
    await user.click(screen.getByRole('button', { name: /submit vote/i }));
    await waitFor(() => expect(answerVote).toBeTypeOf('function'));

    current = NEXT;
    const before = currentCalls();
    await nextCheck();
    await waitFor(() => expect(currentCalls()).toBeGreaterThan(before));
    expect(screen.queryByRole('radio', { name: 'Dan' })).not.toBeInTheDocument();

    answerVote();
    expect(await screen.findByText(/thanks, your vote is in/i)).toBeInTheDocument();
    await nextCheck();
    expect(await screen.findByRole('radio', { name: 'Dan' })).toBeInTheDocument();
  });
});

// The Worker says whose poll it is, from the session: the owner's device may
// have lost its own copy (another device, a cleared report, a refused storage
// write) and must neither be asked to vote nor lose the Close button.
describe('the owner\'s own poll, when this device has no copy of it', () => {
  const MINE = {
    id: POLL_ID,
    mine: true,
    url: VOTE_URL,
    visibility: 'live',
    ballot: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] },
  };

  beforeEach(() => {
    setEntitlement(PRO);
    routeOpen();
    routes['POST /api/polls/current'] = () => json(MINE);
  });

  it('asks with the session, offers no ballot, and picks the running poll back up with its counts and Close', async () => {
    renderTab();

    expect(await screen.findByRole('button', { name: /close poll/i })).toBeInTheDocument();
    expect(screen.queryAllByDisplayValue(VOTE_URL).length + screen.queryAllByText(VOTE_URL).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /submit vote/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(callsTo('POST', '/api/polls/current')[0].headers).toMatchObject({ Authorization: 'Bearer session-token' });
    await waitFor(() => expect(callsTo('GET', `/api/polls/${POLL_ID}/results`).length).toBeGreaterThan(0));
    expect(JSON.parse(localStorage.getItem('toastmaster_poll_draft'))?.poll).toMatchObject({ id: POLL_ID, url: VOTE_URL, visibility: 'live' });
  });

  it('closes it as if it had been opened here', async () => {
    const user = renderTab();
    await user.click(await screen.findByRole('button', { name: /close poll/i }));

    expect(await screen.findByRole('button', { name: /show on stage/i })).toBeInTheDocument();
    expect(callsTo('POST', `/api/polls/${POLL_ID}/close`)).toHaveLength(1);
  });

  it('keeps a poll opened here rather than swapping in the Worker\'s answer', async () => {
    const OTHER = 'QRSTVWXYZ2345678';
    localStorage.setItem('toastmaster_poll_draft', JSON.stringify({
      categories: [{ role: 'Standard Speech', candidates: ['Dan'] }],
      poll: { id: OTHER, url: `https://www.timer-dev.simple-tech.app/vote/${OTHER}`, ballot: { categories: [{ role: 'Standard Speech', candidates: ['Dan'] }] } },
    }));
    routes[`GET /api/polls/${OTHER}/results`] = () => json({ status: 'open', counts: [[0]], byPath: {} });
    renderTab();

    expect(await screen.findByRole('button', { name: /close poll/i })).toBeInTheDocument();
    await waitFor(() => expect(callsTo('GET', `/api/polls/${OTHER}/results`).length).toBeGreaterThan(0));
    expect(JSON.parse(localStorage.getItem('toastmaster_poll_draft')).poll.id).toBe(OTHER);
  });

  it('leaves the setup alone when the open poll is someone else\'s', async () => {
    routes['POST /api/polls/current'] = () => json({ ...MINE, mine: false, url: undefined });
    renderTab();

    expect(await screen.findByRole('button', { name: /submit vote/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open poll/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close poll/i })).not.toBeInTheDocument();
  });
});
