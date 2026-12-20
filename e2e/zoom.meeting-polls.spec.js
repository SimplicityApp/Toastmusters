import { test, expect } from '@playwright/test';
import { elapse } from './support/clock.js';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';
import * as workerModule from '../worker/index.js';
import { makeDurableObjectNamespace, makeKv, makeCtx, makeEmptyAssets } from '../worker/durable-object-fake.js';
import { mintSessionToken } from '../worker/session-token.js';
import { entitlementKey } from '../worker/entitlements.js';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

/**
 * Meeting polls (#80) in a plain browser. The Zoom app half stubs the Worker
 * with page.route; the voting page half runs the real Worker in-process (its
 * HTML, its inline script and its API, against an in-memory PollRoom), since
 * /vote/<id> is Worker-rendered and the dev server cannot serve it.
 *
 * Outside Zoom the app has no context; it still asks POST /api/polls/current
 * (the server decides), which is what lets the vote view be stubbed here.
 */

const POLL_ID = 'ABCDEFGHJKMNPQRS';
const VOTE_URL = `https://www.timer-dev.simple-tech.app/vote/${POLL_ID}`;
const DEFAULT_ROLES = ['Table Topics Speech', 'Standard Speech', 'Table Topics Evaluation'];

const report = (name, role, finishedAt) => ({ speechId: `${name}-${finishedAt}`, name, role, duration: '1:30', color: 'green', comments: '', disqualified: false, finishedAt });
const REPORTS = [
  report('Bob', 'Table Topics Speech', 1_000),
  report('Alice', 'Standard Speech', 2_000),
  report('Carol', 'Table Topics Speech', 3_000),
  report('Bob', 'Table Topics Speech', 4_000),
];

async function session(page, { plan = 'pro', flags = { pro: true, polls: true } } = {}) {
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-polls',
        entitlement: plan === 'pro'
          ? { plan: 'pro', status: 'active', entitled: true, source: 'subscription' }
          : { plan: 'free', status: null, entitled: false, source: 'none' },
        flags,
      },
    })
  );
}

async function seed(page, entries) {
  await page.addInitScript((values) => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(value));
  }, entries);
}

/** No poll open in this meeting, unless a test says otherwise. */
async function noCurrentPoll(page) {
  await page.route('**/api/polls/current', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }));
}

/** Fails on an assertion, not a click timeout, when the tab is missing. */
async function openPollTab(page) {
  const tab = page.getByRole('button', { name: 'POLL', exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
}

const tabs = (page) => page.getByRole('navigation', { name: 'Tabs' }).getByRole('button');
const categories = (page) => page.getByRole('group').filter({ has: page.getByRole('combobox', { name: /role/i }) });
const candidateValues = (group) =>
  group.getByRole('textbox', { name: /candidate/i }).evaluateAll((inputs) => inputs.map((input) => input.value));

// ---------------------------------------------------------------------------

test.describe('the POLL tab', () => {
  test('sits after REPORT with the polls flag on', async ({ page }) => {
    await session(page);
    await noCurrentPoll(page);
    await page.goto('/zoom/');
    await expect(tabs(page)).toHaveText(['AGENDA', 'LIVE', 'REPORT', 'POLL']);
  });

  test('is there with the polls flag off too, locked like Sounds: coming soon, the setup greyed out', async ({ page }) => {
    await session(page, { flags: { pro: true } });
    await noCurrentPoll(page);
    await page.goto('/zoom/');
    await expect(tabs(page)).toHaveText(['AGENDA', 'LIVE', 'REPORT', 'POLL']);
    await openPollTab(page);
    await expect(page.getByTestId('poll-lock')).toHaveText('Hold tight! Polls are coming soon.');
    await expect(page.getByTestId('poll-setup-locked')).toHaveAttribute('disabled', '');
    await expect(page.getByRole('combobox', { name: 'Role' }).first()).toBeDisabled();
    await expect(page.getByRole('button', { name: /upgrade to pro/i })).toHaveCount(0);
    // Until polls are out, nobody can open one, so the panel never asks the Worker for it.
    await expect(page.getByText(/vote now/i)).toHaveCount(0);
  });

  // AC-1
  test('locks the setup on the free plan behind Upgrade to Pro, greyed out', async ({ page }) => {
    await session(page, { plan: 'free' });
    await noCurrentPoll(page);
    await page.goto('/zoom/');
    await openPollTab(page);

    await expect(page.getByTestId('poll-lock')).toContainText('Running a poll is a Pro feature.');
    await expect(page.getByTestId('poll-lock').getByRole('button', { name: /upgrade to pro/i })).toBeVisible();
    await expect(page.getByTestId('poll-setup-locked')).toHaveAttribute('disabled', '');
    await expect(page.getByRole('combobox', { name: 'Role' }).first()).toBeDisabled();
  });
});

test.describe('a Pro organizer runs a poll', () => {
  test.beforeEach(async ({ page }) => {
    await session(page);
    await noCurrentPoll(page);
    await seed(page, { toastmaster_reports: REPORTS });
  });

  // AC-2, AC-5
  test('the ballot starts from the three usual categories, filled with this meeting\'s speakers', async ({ page }) => {
    await page.goto('/zoom/');
    await openPollTab(page);

    await expect(categories(page)).toHaveCount(3);
    for (const [i, role] of DEFAULT_ROLES.entries()) {
      await expect(categories(page).nth(i).getByRole('combobox', { name: /role/i })).toHaveValue(role);
    }
    expect(await candidateValues(categories(page).nth(0))).toEqual(['Bob', 'Carol']);
    expect(await candidateValues(categories(page).nth(1))).toEqual(['Alice']);
    expect(await candidateValues(categories(page).nth(2))).toEqual(['', '', '']);
  });

  // AC-3
  test('categories and candidates can be added and removed', async ({ page }) => {
    await page.goto('/zoom/');
    await openPollTab(page);

    await page.getByRole('button', { name: /add category/i }).click();
    await expect(categories(page)).toHaveCount(4);
    await categories(page).nth(3).getByRole('button', { name: /remove category/i }).click();
    await expect(categories(page)).toHaveCount(3);

    const topics = categories(page).nth(0);
    await topics.getByRole('button', { name: /add candidate/i }).click();
    await expect(topics.getByRole('textbox', { name: /candidate/i })).toHaveCount(3);
    await topics.getByRole('button', { name: /remove candidate/i }).first().click();
    await expect(topics.getByRole('textbox', { name: /candidate/i })).toHaveCount(2);
  });

  // Seen in the real Zoom client on 2026-12-07: the chat post was unticked,
  // the app reloaded, and the box was ticked again.
  test('this meeting\'s choices survive a reload of the app', async ({ page }) => {
    await page.goto('/zoom/');
    await openPollTab(page);
    const chat = page.getByRole('checkbox', { name: /post the voting link/i });
    const visibility = page.getByRole('combobox', { name: /who sees the results/i });
    await expect(chat).toBeChecked();
    await chat.uncheck();
    await visibility.selectOption('live');

    await page.reload();
    await openPollTab(page);
    await expect(chat).not.toBeChecked();
    await expect(visibility).toHaveValue('live');
  });

  // AC-7, AC-8, AC-9
  test('open, watch the counts, close, reveal the winners, and find them on the Report tab', async ({ page }) => {
    let resultReads = 0;
    await page.route('**/api/polls', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: POLL_ID, url: VOTE_URL } }) : route.fallback()
    );
    await page.route(`**/api/polls/${POLL_ID}/results`, (route) => {
      resultReads += 1;
      route.fulfill({
        json: { status: 'open', counts: [[resultReads, 1], [1], [0, 0, 0]], byPath: { zoom: [[resultReads, 0], [1], [0, 0, 0]], guest: [[0, 0], [0], [0, 0, 0]], link: [[0, 1], [0], [0, 0, 0]] } },
      });
    });
    await page.route(`**/api/polls/${POLL_ID}/close`, (route) =>
      route.fulfill({
        json: {
          counts: [[2, 2], [3], [0, 0, 0]],
          byPath: { zoom: [[1, 1], [2], [0, 0, 0]], guest: [[0, 0], [0], [0, 0, 0]], link: [[1, 1], [1], [0, 0, 0]] },
          winners: [['Bob', 'Carol'], ['Alice'], []],
        },
      })
    );

    await page.goto('/zoom/');
    await openPollTab(page);
    await expect(page.getByRole('button', { name: /open poll/i })).toBeVisible();
    await page.getByRole('button', { name: /open poll/i }).click();
    await expect(page.getByText(VOTE_URL).or(page.locator(`input[value="${VOTE_URL}"]`)).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /copy link/i })).toBeVisible();

    // Every five seconds while the tab is open.
    await expect.poll(() => resultReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

    await page.getByRole('button', { name: /close poll/i }).click();
    await expect(page.getByRole('button', { name: /show on stage/i })).toBeVisible();
    await expect(page.getByText(/No votes/i).first()).toBeVisible();

    await page.getByRole('button', { name: 'REPORT', exact: true }).click();
    await expect(page.getByText(/winners?/i).first()).toBeVisible();
    await expect(page.getByText(/No votes/i).first()).toBeVisible();
  });
});

// #197: Zoom asks the owner "Toastmasters Timer wants to send an invitation to
// all meeting participants" in the meeting window, and answers the app's call
// only once they choose. A module stands in for @zoom/appssdk: its invitation
// stays unanswered until the test answers it, as Allow or as Don't allow.
const INVITE_SDK = `
const invites = (window.__e2eInvites = []);
window.__e2eInviteCalls = 0;
window.__e2eAnswerInvite = (answer) => {
  const pending = invites.shift();
  if (!pending) return false;
  if (answer === 'allow') pending.resolve({ invitationUUID: 'e2e-invitation' });
  // The shape of @zoom/appssdk's ZoomApiError; the code is made up.
  else pending.reject(Object.assign(new Error('The user denied the request'), { code: 10233, requestId: 'e2e-call' }));
  return true;
};
const impl = {
  config: async () => ({ runningContext: 'inMeeting', unsupportedApis: [], auth: { status: 'authorized' } }),
  getUserContext: async () => ({ status: 'authorized', role: 'host', screenName: 'E2E Owner' }),
  getAppContext: async () => ({ context: 'e2e-app-context' }),
  getRunningContext: async () => ({ context: 'inMeeting' }),
  getMeetingParticipants: async () => ({ participants: [] }),
  callZoomApi: (apiName) => {
    if (apiName !== 'sendAppInvitationToAllParticipants') return Promise.resolve({});
    window.__e2eInviteCalls += 1;
    return new Promise((resolve, reject) => invites.push({ resolve, reject }));
  },
};
const sdk = new Proxy(impl, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (prop === 'then' || typeof prop !== 'string') return undefined;
    if (prop.startsWith('on') || prop.startsWith('off')) return () => {};
    return async () => ({});
  },
});
export default sdk;
`;

test.describe('Invite everyone inside Zoom (#197)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/.vite/deps/@zoom_appssdk.js*', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: INVITE_SDK })
    );
    await session(page);
    await noCurrentPoll(page);
    await seed(page, { toastmaster_reports: REPORTS });
    await page.route('**/api/polls', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: POLL_ID, url: VOTE_URL } }) : route.fallback()
    );
    await page.route(`**/api/polls/${POLL_ID}/results`, (route) =>
      route.fulfill({ json: { status: 'open', counts: [[0, 0], [0], [0, 0, 0]], byPath: {} } })
    );
    await page.goto('/zoom/');
    await openPollTab(page);
    await page.getByRole('button', { name: /open poll/i }).click();
    await expect(page.locator(`input[value="${VOTE_URL}"]`)).toBeVisible();
  });

  const waitingLine = (page) => page.getByRole('status').filter({ hasText: /zoom is asking you to allow the invitation/i });
  const answer = (page, choice) => page.evaluate((c) => window.__e2eAnswerInvite(c), choice);
  const inviteCalls = (page) => page.evaluate(() => window.__e2eInviteCalls);

  test('waits for Allow in Zoom with the button off, then says the invitation went out', async ({ page }) => {
    await page.getByRole('button', { name: /invite everyone/i }).click();

    await expect(waitingLine(page)).toBeVisible();
    const waiting = page.getByRole('button', { name: /waiting for zoom/i });
    await expect(waiting).toBeDisabled();
    // A second press while Zoom's prompt is open asks Zoom nothing.
    await waiting.click({ force: true });
    expect(await inviteCalls(page)).toBe(1);
    await expect(page.getByText(/could not send the invitation/i)).toHaveCount(0);

    expect(await answer(page, 'allow')).toBe(true);

    await expect(page.getByText('Invitation sent.')).toBeVisible();
    await expect(waitingLine(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /invite everyone/i })).toBeEnabled();
  });

  test('Don\'t allow brings back the button and points at Share and Copy link', async ({ page }) => {
    await page.getByRole('button', { name: /invite everyone/i }).click();
    await expect(waitingLine(page)).toBeVisible();

    expect(await answer(page, 'deny')).toBe(true);

    await expect(page.getByText(/could not send the invitation.*share.*copy the link/i)).toBeVisible();
    await expect(page.getByText('Invitation sent.')).toHaveCount(0);
    await expect(waitingLine(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /invite everyone/i })).toBeEnabled();
    expect(await inviteCalls(page)).toBe(1);
  });
});

// AC-14
test('a participant on the free plan finds the open poll, votes, and is thanked', async ({ page }) => {
  const VOTE_ID = 'VWXYZ23456789ABC';
  let voteBody = null;
  await session(page, { plan: 'free' });
  await page.route('**/api/polls/current', (route) =>
    route.fulfill({ json: { id: VOTE_ID, ballot: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] } } })
  );
  await page.route(`**/api/polls/${VOTE_ID}/votes`, (route) => {
    voteBody = route.request().postDataJSON();
    route.fulfill({ json: { ok: true } });
  });

  await page.goto('/zoom/');
  const banner = page.getByText(/vote now/i).first();
  await expect(banner).toBeVisible();
  await banner.click();

  await expect(page.getByText('Best Speaker').first()).toBeVisible();
  await page.getByRole('radio', { name: 'Bob' }).check();
  await page.getByRole('button', { name: /submit vote/i }).click();

  await expect(page.getByText(/thanks, your vote is in/i).first()).toBeVisible();
  expect(voteBody.choices).toEqual({ 0: 1 });
});

// #196: meetings run polls back to back (Best Table Topics Speaker, then Best
// Speaker). A voter who stays on the POLL tab after one closes gets the next
// ballot there, within one 15-second check, in both looks (MP-21, MP-22).
for (const look of ['today', 'new']) {
  test(`${look === 'new' ? 'new look: ' : ''}a voter left on the POLL tab gets the next poll without leaving it`, async ({ page }) => {
    // The 5 s outcome check and the 15 s check for a new poll run on the page's clock.
    await page.clock.install();
    const FIRST = 'VWXYZ23456789ABC';
    const NEXT = 'QRSTVWXYZ2345678';
    const ballots = {
      [FIRST]: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] },
      [NEXT]: { categories: [{ role: 'Table Topics Evaluation', label: 'Best Evaluator', candidates: ['Carol', 'Dan'] }] },
    };
    let current = FIRST;
    let firstClosed = false;
    if (look === 'new') await chooseNewLook(page);
    await session(page, { plan: 'free', flags: { pro: true, polls: true, new_look: look === 'new' } });
    await page.route('**/api/polls/current', (route) =>
      current
        ? route.fulfill({ json: { id: current, ballot: ballots[current] } })
        : route.fulfill({ status: 404, json: { error: 'not_found' } })
    );
    await page.route(`**/api/polls/${FIRST}/votes`, (route) => route.fulfill({ json: { ok: true } }));
    await page.route(`**/api/polls/${FIRST}/outcome`, (route) =>
      route.fulfill({
        json: firstClosed
          ? { id: FIRST, status: 'closed', visibility: 'after_close', categories: [{ ...ballots[FIRST].categories[0], winners: ['Bob'] }] }
          : { id: FIRST, status: 'open', visibility: 'after_close' },
      })
    );

    await page.goto('/zoom/');
    if (look === 'new') {
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^poll$/i }).click();
    } else {
      await openPollTab(page);
    }
    await page.getByRole('radio', { name: 'Bob' }).check();
    await page.getByRole('button', { name: /submit vote/i }).click();
    await expect(page.getByText(/thanks, your vote is in/i)).toBeVisible();

    // The owner closes the first poll: its winners show where the ballot was.
    current = null;
    firstClosed = true;
    await elapse(page, 5_000);
    await expect(page.getByTestId('poll-outcome')).toContainText('Bob');

    // The owner opens the next one; the voter has not touched the tabs.
    current = NEXT;
    await elapse(page, 15_000);
    await expect(page.getByRole('radio', { name: 'Dan' })).toBeVisible();
    await expect(page.getByText('Best Evaluator')).toBeVisible();
    await expect(page.getByTestId('poll-outcome')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /submit vote/i })).toBeVisible();
  });
}

// MP-15's "A's own app shows no Vote now", and the owner keeps Close. The
// Worker says whose poll it is from the session (mine: true), so this holds on
// a device with no copy of the poll: seen in prod 2026-12-07, where the host's
// device lost it, offered the host their own poll and showed setup, not Close.
test('the host is never asked to vote in their own poll, and gets it back on a device with no copy', async ({ page }) => {
  // The 15 s check for a poll to vote in runs on the page's clock.
  await page.clock.install();
  let currentAuth = null;
  let currentChecks = 0;
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-polls',
        token: 'e2e-session-token',
        entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
        flags: { pro: true, polls: true },
      },
    })
  );
  await page.route('**/api/polls/current', async (route) => {
    currentChecks += 1;
    currentAuth = (await route.request().allHeaders()).authorization ?? currentAuth;
    await route.fulfill({
      json: { id: POLL_ID, mine: true, url: VOTE_URL, visibility: 'after_close', ballot: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] } },
    });
  });
  await page.route(`**/api/polls/${POLL_ID}/results`, (route) =>
    route.fulfill({ json: { status: 'open', counts: [[2, 1]], byPath: { zoom: [[2, 1]], guest: [[0, 0]], link: [[0, 0]] } } })
  );

  // Outside Zoom the app never signs in; inside, the session leaves this token.
  await page.addInitScript(() => sessionStorage.setItem('toastmaster_session_token', 'e2e-session-token'));

  await page.goto('/zoom/');
  await expect.poll(() => currentAuth, { timeout: 20_000 }).toBe('Bearer e2e-session-token');
  await expect(page.getByText(/vote now/i)).toHaveCount(0);

  await openPollTab(page);
  await expect(page.getByRole('button', { name: /close poll/i })).toBeVisible();
  await expect(page.locator(`input[value="${VOTE_URL}"]`)).toBeVisible();
  await expect(page.getByRole('button', { name: /submit vote/i })).toHaveCount(0);
  await expect(page.getByText('Alice: 2')).toBeVisible();

  // And away from the tab again: still no banner for the owner.
  // After the next check, not before it.
  await page.getByRole('button', { name: 'AGENDA', exact: true }).click();
  const checksBefore = currentChecks;
  await elapse(page, 16_000);
  await expect.poll(() => currentChecks).toBeGreaterThan(checksBefore);
  await page.waitForTimeout(250);
  await expect(page.getByText(/vote now/i)).toHaveCount(0);
});

// AC-6: the backup link, against the real Worker.
test.describe('the voting page /vote/<id>', () => {
  const ORIGIN = 'https://www.timer-dev.simple-tech.app';
  let env;
  let ctx;

  const workerFetch = (path, { method = 'GET', uid, body } = {}) =>
    workerModule.default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          host: 'www.timer-dev.simple-tech.app',
          'content-type': 'application/json',
          ...(uid ? { authorization: `Bearer ${mintSessionToken(uid, env.SESSION_SIGNING_KEY)}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      ctx
    );

  test.beforeEach(async ({ page }) => {
    env = {
      PROFILES: makeKv(),
      ASSETS: makeEmptyAssets(),
      SESSION_SIGNING_KEY: 'e2e-session-signing-key',
      ZOOM_CLIENT_SECRET: 'e2e-zoom-client-secret',
      ENTITLEMENT_ENFORCE: '1',
      FLAGS_FORCE: '1',
      WEB_ORIGIN: ORIGIN,
    };
    env.POLL_ROOM = makeDurableObjectNamespace(workerModule.PollRoom, () => env);
    ctx = makeCtx();
    await env.PROFILES.put(entitlementKey('owner-uid'), JSON.stringify({ status: 'active', currentPeriodEnd: Date.now() + 1e10 }));

    // Every request to the site goes to the in-process Worker.
    await page.route(`${ORIGIN}/**`, async (route) => {
      const request = route.request();
      const method = request.method();
      const res = await workerModule.default.fetch(
        new Request(request.url(), {
          method,
          headers: { ...request.headers(), host: 'www.timer-dev.simple-tech.app', 'cf-connecting-ip': '198.51.100.9' },
          ...(method === 'GET' || method === 'HEAD' ? {} : { body: request.postDataBuffer() }),
        }),
        env,
        ctx
      );
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
  });

  async function openPoll() {
    const res = await workerFetch('/api/polls', {
      method: 'POST',
      uid: 'owner-uid',
      body: { ballot: { categories: [{ role: 'Standard Speech', label: 'Best Speaker', candidates: ['Alice', 'Bob'] }] } },
    });
    expect(res.ok).toBe(true);
    return (await res.json()).id;
  }

  test('shows the ballot to a browser with no sign-in, takes one vote per device, and never shows a count', async ({ page }) => {
    const id = await openPoll();

    const response = await page.goto(`${ORIGIN}/vote/${id}`);
    expect(response.status()).toBe(200);
    await expect(page.getByText('Best Speaker').first()).toBeVisible();
    await expect(page.getByText(/one vote per device/i).first()).toBeVisible();

    await page.getByRole('radio', { name: 'Bob' }).check();
    await page.getByRole('button', { name: /submit vote/i }).click();
    await expect(page.getByText(/thanks/i).first()).toBeVisible();

    const results = await (await workerFetch(`/api/polls/${id}/results`, { uid: 'owner-uid' })).json();
    expect(results.counts[0][1]).toBe(1);
    expect(results.byPath.link[0][1]).toBe(1);

    // Same browser, same device token: refused, and the count stays put.
    await page.reload();
    await page.getByRole('radio', { name: 'Alice' }).check();
    await page.getByRole('button', { name: /submit vote/i }).click();
    await expect(page.getByText(/already voted/i).first()).toBeVisible();
    const after = await (await workerFetch(`/api/polls/${id}/results`, { uid: 'owner-uid' })).json();
    expect(after.counts[0][0] ?? 0).toBe(0);

    await expect(page.getByText(/\b\d+ votes?\b/i)).toHaveCount(0);
  });

  test('says the poll is closed once the owner closes it', async ({ page }) => {
    const id = await openPoll();
    expect((await workerFetch(`/api/polls/${id}/close`, { method: 'POST', uid: 'owner-uid' })).ok).toBe(true);

    await page.goto(`${ORIGIN}/vote/${id}`);
    await expect(page.getByText(/closed/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /submit vote/i })).toHaveCount(0);
  });

  test('is a real 404 for an id nobody minted', async ({ page }) => {
    const response = await page.goto(`${ORIGIN}/vote/ZZZZZZZZZZZZZZZZ`);
    expect(response.status()).toBe(404);
  });
});
