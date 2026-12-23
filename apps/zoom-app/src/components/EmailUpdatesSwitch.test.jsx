import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EMAIL_UPDATES_WORDING, recordSpeechFinished, resetFlagsForTests } from '@toastmaster-timer/shared';
import Footer from './Footer';
import { ToastProvider } from '../context/ToastContext';
import { LookContext } from '../b/LookContext';
import { getEmailUpdates, setEmailUpdates } from '../utils/emailUpdates';
import { trackEvent } from '../utils/posthog';

// The email switch in the footer's Feedback menu, its "Learn more", and the dot
// that points at it. Stubbed as in Footer.test.jsx: the real module pulls in
// @zoom/appssdk.
vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const at = (status) => ({ status, postalAddress: '1 Main St, Townsville' });
const theSwitch = () => screen.queryByRole('menuitemcheckbox', { name: 'Email me about new features' });
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
const feedback = () => screen.getByRole('button', { name: /^Feedback/ });
const sent = () => fetch.mock.calls.map(([url, init]) => [url, init.headers.Authorization, JSON.parse(init.body)]);
const YES = { on: true, wording: EMAIL_UPDATES_WORDING };

let respond;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetFlagsForTests();
  sessionStorage.setItem('toastmaster_session_token', 'session-token');
  respond = async () => ({ ok: true });
  vi.stubGlobal('fetch', vi.fn((url, init) => respond(url, init)));
  setEmailUpdates(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function openMenu(state, look = 'classic') {
  setEmailUpdates(state);
  render(
    <ToastProvider>
      <LookContext.Provider value={look}><Footer /></LookContext.Provider>
    </ToastProvider>
  );
  fireEvent.click(feedback());
}

const learnMore = () => fireEvent.click(screen.getByRole('menuitem', { name: 'Learn more' }));

describe('the switch', () => {
  it('starts off, says what the emails are for, and is no yes until it is pressed', () => {
    openMenu(at('ask'));
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(theSwitch()).toHaveAccessibleDescription('And offers, now and then.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a yes with the words it answered, and stays in view so it can be taken back', async () => {
    openMenu(at('ask'));
    fireEvent.click(theSwitch());
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(await screen.findByText(/^Thank you/)).toBeInTheDocument();
    expect(sent()).toEqual([['/api/zoom/email-updates', 'Bearer session-token', YES]]);
    expect(getEmailUpdates().status).toBe('on');
    expect(trackEvent).toHaveBeenCalledWith('email_updates_answered', { answer: 'yes', source: 'switch' });

    fireEvent.click(theSwitch());
    expect(await screen.findByText(/we won't email you/)).toBeInTheDocument();
    expect(sent()[1][2]).toEqual({ on: false });
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('goes back, and says so, when the answer did not save', async () => {
    respond = async () => ({ ok: false });
    openMenu(at('ask'));
    fireEvent.click(theSwitch());
    expect(await screen.findByText(/may not have saved/)).toBeInTheDocument();
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(getEmailUpdates().status).toBe('ask');
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('on a stalled connection takes one press, gives up after 8 seconds, and says so even with the menu closed', async () => {
    vi.useFakeTimers();
    respond = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
    openMenu(at('on'));
    fireEvent.click(theSwitch());
    fireEvent.click(theSwitch());
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(feedback());
    expect(theSwitch()).toBeNull();

    await act(async () => vi.advanceTimersByTime(8000));
    expect(screen.getByText(/may not have saved/)).toBeInTheDocument();
    fireEvent.click(feedback());
    // Nobody may go on believing the emails stopped.
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
  });

  it('is reached with the arrow keys, like the rest of the menu', () => {
    openMenu(at('ask'));
    const menu = screen.getByRole('menu', { name: 'Feedback' });
    screen.getByRole('menuitem', { name: 'Rate the app' }).focus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(theSwitch()).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Learn more' })).toHaveFocus();
  });

  it('is not there where there is nothing to offer', () => {
    openMenu(null);
    expect(theSwitch()).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Send feedback', 'Rate the app']);
  });

  it('a yes can be taken back even where nobody new is offered it', async () => {
    openMenu({ status: 'on', postalAddress: null });
    fireEvent.click(theSwitch());
    expect(await screen.findByText(/we won't email you/)).toBeInTheDocument();
    expect(getEmailUpdates()).toBeNull();
    expect(theSwitch()).toBeNull();
  });
});

describe.each(['classic', 'b'])('Learn more, %s look', (look) => {
  const question = () => screen.findByRole('dialog', { name: 'Email me about new features?' });

  it('says what the emails are for, who sends them and how to stop, and pressing nothing changes nothing', async () => {
    openMenu(at('ask'), look);
    learnMore();
    const dialog = await question();
    expect(dialog).toHaveTextContent('new features, offers and important changes');
    expect(dialog).toHaveTextContent('Toastmusters Timer, 1 Main St, Townsville, hello@toastmusters.com');
    expect(dialog).toHaveTextContent('You can stop any time');
    // Landing on Yes would let a stray Enter or Space say it.
    expect(document.activeElement).toHaveAccessibleName('Close');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(feedback()).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('No thanks just closes', async () => {
    openMenu(at('ask'), look);
    learnMore();
    await question();
    press('No thanks');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('Yes switches it on', async () => {
    openMenu(at('off'), look);
    learnMore();
    await question();
    press('Yes, email me');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/^Thank you/)).toBeInTheDocument();
    expect(sent()[0][2]).toEqual(YES);
    expect(trackEvent).toHaveBeenCalledWith('email_updates_answered', { answer: 'yes', source: 'learn_more' });
  });

  it('once on, offers to stop them or keep them', async () => {
    openMenu({ status: 'on', postalAddress: null }, look);
    learnMore();
    const dialog = await screen.findByRole('dialog', { name: 'Emails about new features are on' });
    expect(dialog).toHaveTextContent('From Toastmusters Timer, hello@toastmusters.com.');
    expect(screen.getByRole('button', { name: 'Keep them' })).toBeInTheDocument();
    press('Stop the emails');
    expect(await screen.findByText(/we won't email you/)).toBeInTheDocument();
    expect(sent()[0][2]).toEqual({ on: false });
  });

  it('keeps Tab inside, even when the control that had focus is gone', async () => {
    openMenu(at('ask'), look);
    learnMore();
    await question();
    document.activeElement.blur();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toHaveAccessibleName('Close');
    document.activeElement.blur();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toHaveAccessibleName('Yes, email me');
  });
});

describe('the dot on Feedback', () => {
  const dot = () => screen.queryByTestId('feedback-new-dot');
  const show = () => render(<ToastProvider><Footer /></ToastProvider>);
  const finish = (count) => act(() => {
    for (let i = 0; i < count; i += 1) recordSpeechFinished();
  });

  it('comes after three speeches and goes for good once the menu has been opened', () => {
    setEmailUpdates(at('ask'));
    const first = show();
    finish(2);
    expect(dot()).toBeNull();
    finish(1);
    expect(dot()).toBeInTheDocument();
    expect(feedback()).toHaveAccessibleName('Feedback, new');
    fireEvent.click(feedback());
    expect(dot()).toBeNull();

    first.unmount();
    show();
    expect(dot()).toBeNull();
  });

  it.each([['nothing to offer', null], ['a yes', at('on')], ['a no', at('off')]])('never shows with %s on record', (_label, state) => {
    setEmailUpdates(state);
    show();
    finish(5);
    expect(dot()).toBeNull();
  });

  it('is not used up by a menu that had no switch in it', () => {
    show();
    finish(3);
    fireEvent.click(feedback());
    fireEvent.click(feedback());
    act(() => setEmailUpdates(at('ask')));
    expect(dot()).toBeInTheDocument();
  });
});

describe('what the session answered', () => {
  it.each([undefined, null, {}, { status: 'maybe', postalAddress: 'x' }, { status: 'ask' }])('offers nothing for %j', (value) => {
    setEmailUpdates(value);
    expect(getEmailUpdates()).toBeNull();
  });
});
