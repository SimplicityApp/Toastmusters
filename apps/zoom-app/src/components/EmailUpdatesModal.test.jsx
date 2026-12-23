import '@testing-library/jest-dom';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EMAIL_PROMPT, EMAIL_UPDATES_WORDING, loadPromptState, recordSpeechFinished, resetFlagsForTests } from '@toastmaster-timer/shared';
import EmailUpdatesModal from './EmailUpdatesModal';
import Footer from './Footer';
import PeriodicPrompts from './PeriodicPrompts';
import { ToastProvider } from '../context/ToastContext';
import { LookContext } from '../b/LookContext';
import { getEmailUpdates, setEmailUpdates } from '../utils/emailUpdates';
import { trackEvent } from '../utils/posthog';

// Stubbed as in Footer.test.jsx: the real module pulls in @zoom/appssdk.
vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../context/TimerContext', () => ({ useTimerTick: () => ({ isRunning: false }) }));

const at = (status) => ({ status, postalAddress: '1 Main St, Townsville' });
const question = () => screen.queryByRole('dialog', { name: 'Email me about new features?' });
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

let answers;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  localStorage.clear();
  resetFlagsForTests();
  sessionStorage.setItem('toastmaster_session_token', 'session-token');
  answers = { ok: true };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: answers.ok, json: async () => ({}) })));
  setEmailUpdates(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sent = () => fetch.mock.calls.map(([url, init]) => [url, init.headers.Authorization, JSON.parse(init.body)]);

describe('the question', () => {
  function open(status, look = 'classic') {
    setEmailUpdates(at(status));
    const handlers = { onAnswered: vi.fn(), onDismiss: vi.fn() };
    // Closes as its two doors do: by taking the dialog away.
    function Door() {
      const [open, setOpen] = useState(true);
      const leave = (then) => (...args) => { then(...args); setOpen(false); };
      return open && <EmailUpdatesModal source="menu" onAnswered={leave(handlers.onAnswered)} onDismiss={leave(handlers.onDismiss)} />;
    }
    render(
      <ToastProvider>
        <LookContext.Provider value={look}><Door /></LookContext.Provider>
      </ToastProvider>
    );
    return handlers;
  }

  it('says what the emails are for, who sends them and how to stop, and has chosen nothing', () => {
    open('ask');
    const dialog = question();
    expect(dialog).toHaveTextContent('new features, offers and important changes');
    expect(dialog).toHaveTextContent('Toastmusters Timer, 1 Main St, Townsville, hello@toastmusters.com');
    expect(dialog).toHaveTextContent('You can stop any time');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a yes with the words it answered, says thank you, then closes once', async () => {
    const { onAnswered } = open('ask');
    press('Yes, email me');
    expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
    expect(sent()).toEqual([['/api/zoom/email-updates', 'Bearer session-token', { on: true, wording: EMAIL_UPDATES_WORDING }]]);
    expect(getEmailUpdates().status).toBe('on');
    expect(trackEvent).toHaveBeenCalledWith('email_updates_answered', { answer: 'yes', source: 'menu' });

    press('Close');
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(true);
  });

  it('closes the thank-you by itself', async () => {
    const { onAnswered } = open('ask');
    press('Yes, email me');
    await screen.findByRole('status');
    act(() => vi.advanceTimersByTime(2000));
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('sends a no as well, so nobody who said it is written to', async () => {
    open('ask');
    press('No thanks');
    expect(await screen.findByRole('status')).toHaveTextContent("we won't email you");
    expect(sent()[0][2]).toEqual({ on: false });
  });

  it('closing it answers nothing', () => {
    const { onAnswered, onDismiss } = open('ask');
    press('Close');
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['classic', 'b'])('works from the keyboard in the %s look: focus moves in, Escape closes and answers nothing', (look) => {
    const { onAnswered, onDismiss } = open('ask', look);
    expect(question()).toContainElement(document.activeElement);
    // Landing on Yes would let a stray Enter or Space say it.
    expect(document.activeElement).toHaveAccessibleName('Close');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a stalled connection never holds the dialog: it can be closed, and the save gives up', async () => {
    fetch.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const { onDismiss } = open('ask');
    press('Yes, email me');
    expect(screen.getByRole('button', { name: 'Yes, email me' })).toBeDisabled();
    press('Close');
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();

    // The window is gone, so a toast says it: nobody may believe an answer that was lost.
    await act(async () => vi.advanceTimersByTime(8000));
    expect(await screen.findByText(/answer about email updates didn't save/)).toBeInTheDocument();
    expect(getEmailUpdates().status).toBe('ask');
  });

  it('keeps Tab inside after a save disabled the button that had focus', async () => {
    answers.ok = false;
    open('ask');
    press('Yes, email me');
    await screen.findByRole('alert');
    document.activeElement.blur();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toHaveAccessibleName('Close');
    document.activeElement.blur();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toHaveAccessibleName('Yes, email me');
  });

  it('says so when the answer did not save, and can be tried again', async () => {
    answers.ok = false;
    const { onAnswered } = open('ask');
    press('Yes, email me');
    expect(await screen.findByRole('alert')).toHaveTextContent("didn't save");
    expect(getEmailUpdates().status).toBe('ask');
    expect(trackEvent).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();

    answers.ok = true;
    press('Yes, email me');
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('lets someone who said yes keep the emails', () => {
    const { onDismiss } = open('on');
    expect(screen.getByRole('dialog', { name: 'Email updates are on' })).toBeInTheDocument();
    press('Keep them');
    expect(onDismiss).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops the emails for someone who said yes', async () => {
    open('on');
    press('Stop the emails');
    expect(await screen.findByRole('status')).toHaveTextContent("we won't email you");
    expect(sent()[0][2]).toEqual({ on: false });
  });

  it('sends nothing when someone who already said no says it again', () => {
    const { onDismiss } = open('off');
    press('No thanks');
    expect(onDismiss).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('when it is asked', () => {
  const finish = (count) => act(() => {
    for (let i = 0; i < count; i += 1) recordSpeechFinished();
  });
  const wait = () => act(() => vi.advanceTimersByTime(5000));
  // The club question comes first; answered here, so the next one is due.
  const clubAnswered = () =>
    localStorage.setItem('toastmaster_prompts', JSON.stringify({ speechesFinished: 0, prompts: { club: { asks: 1, resolution: 'answered' } } }));

  it('comes after three speeches, a moment after Finish, and a yes ends it for good', async () => {
    clubAnswered();
    setEmailUpdates(at('ask'));
    render(<ToastProvider><PeriodicPrompts /></ToastProvider>);
    finish(2);
    wait();
    expect(question()).toBeNull();
    finish(1);
    expect(question()).toBeNull();
    wait();
    await waitFor(() => expect(question()).toBeInTheDocument());

    press('Yes, email me');
    await screen.findByRole('status');
    act(() => vi.advanceTimersByTime(2000));
    expect(question()).toBeNull();
    expect(loadPromptState().prompts[EMAIL_PROMPT].resolution).toBe('answered');
  });

  it('No thanks ends it for good too', async () => {
    clubAnswered();
    setEmailUpdates(at('ask'));
    render(<ToastProvider><PeriodicPrompts /></ToastProvider>);
    finish(3);
    wait();
    await waitFor(() => expect(question()).toBeInTheDocument());
    press('No thanks');
    await screen.findByRole('status');
    act(() => vi.advanceTimersByTime(2000));
    expect(loadPromptState().prompts[EMAIL_PROMPT].resolution).toBe('declined');
  });

  it.each([['nothing to offer', null], ['already yes', at('on')], ['already no', at('off')]])('is not asked with %s', (_label, state) => {
    clubAnswered();
    setEmailUpdates(state);
    render(<ToastProvider><PeriodicPrompts /></ToastProvider>);
    finish(8);
    wait();
    expect(question()).toBeNull();
    expect(loadPromptState().prompts[EMAIL_PROMPT].asks).toBe(0);
  });
});

describe('the Feedback menu', () => {
  const openMenu = () => {
    render(<ToastProvider><Footer /></ToastProvider>);
    press('Feedback');
  };

  it('has no Email updates where there is nothing to offer', () => {
    openMenu();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Send feedback', 'Rate the app']);
  });

  it.each([['on', 'Email updates: on', 'Email updates are on'], ['off', 'Email updates: off', 'Email me about new features?']])(
    'shows they are %s and opens the way to change it',
    async (status, label, title) => {
      setEmailUpdates(at(status));
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
    }
  );
});

describe('what the session answered', () => {
  it.each([undefined, null, {}, { status: 'maybe', postalAddress: 'x' }, { status: 'ask' }])('offers nothing for %j', (value) => {
    setEmailUpdates(value);
    expect(getEmailUpdates()).toBeNull();
  });

  it('keeps a yes that can be taken back even where nobody is asked, then offers nothing more', async () => {
    setEmailUpdates({ status: 'on', postalAddress: null });
    render(<ToastProvider><Footer /></ToastProvider>);
    press('Feedback');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Email updates: on' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop the emails' }));
    expect(await screen.findByRole('status')).toHaveTextContent("we won't email you");
    expect(getEmailUpdates()).toBeNull();
  });
});
