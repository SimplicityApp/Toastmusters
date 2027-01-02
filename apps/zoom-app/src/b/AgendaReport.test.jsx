import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import AgendaTabB from './AgendaTabB';
import ReportTabB from './ReportTabB';
import RulesSheet from './RulesSheet';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
// The real dialog loads Stripe's prices; here it only has to open and close.
vi.mock('../components/UpgradeModal', () => ({
  default: ({ onClose }) => (
    <div role="dialog" aria-label="Upgrade to Pro">
      <button type="button" onClick={onClose}>
        Close upgrade
      </button>
    </div>
  ),
}));
vi.mock('../utils/zoomSdk', () => ({
  getVideoState: vi.fn().mockResolvedValue(null),
  setVideoState: vi.fn(),
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  clearVideoPipelines: vi.fn().mockResolvedValue({ ok: true, declined: false, ungranted: [], lostBackground: false }),
  isOverlayActive: vi.fn(() => false),
  getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
  getSdkStatus: vi.fn(() => ({ initialized: true, available: false, sdkExists: false, missingApis: [], apiCount: 0 })),
  setLogCallback: vi.fn(),
  getOverlayMode: vi.fn(() => 'camera'),
  setOverlayMode: vi.fn().mockResolvedValue(undefined),
  getOverlayTimePosition: vi.fn(() => ({ x: 0.18, y: 0.3 })),
  setOverlayTimePosition: vi.fn(),
  getOverlayTimeScale: vi.fn(() => 0.18),
  setOverlayTimeScale: vi.fn((scale) => scale),
  OVERLAY_TIME_SCALE_MIN: 0.06,
  OVERLAY_TIME_SCALE_MAX: 0.45,
  OVERLAY_TIME_SCALE_STEP: 0.09,
  isOverlayTimeVisible: vi.fn(() => true),
  setOverlayTimeVisible: vi.fn(),
  setOverlayTimeLabel: vi.fn(),
  setPopoutChangeCallback: vi.fn(),
  setShareChangeCallback: vi.fn(),
  setAppShare: vi.fn(),
  setAppPopout: vi.fn(),
  isAppShareActive: vi.fn(() => false),
  isAppPoppedOut: vi.fn(() => false),
  isVideoOverlayMode: vi.fn((mode) => mode !== 'stage'),
  getClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  setClubBadgePlacement: vi.fn((patch) => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true, ...patch })),
  resetClubBadgePlacement: vi.fn(() => ({ x: 0.8, y: 0.12, scale: 0.12, visible: true })),
  isClubBadgeMoved: vi.fn(() => false),
  getZoomParticipants: vi.fn().mockResolvedValue({ participants: [], role: 'host', restricted: false }),
  getCardFileUrl: vi.fn((file) => `/cards/${file}`),
  notifyCardImagesChanged: vi.fn(),
  preloadBackgroundImages: vi.fn(),
  notifyOwnBackgroundChanged: vi.fn(),
  applyOwnBackground: vi.fn(),
  removeOwnBackground: vi.fn(),
  openExternalUrl: vi.fn(async () => true),
  OVERLAY_MODE_CARD: 'card',
  OVERLAY_MODE_CAMERA: 'camera',
  OVERLAY_MODE_STAGE: 'stage',
}));
vi.mock('../utils/zoomIdentity', () => ({
  resolveZoomIdentity: vi.fn(async () => ({ identified: false })),
  getSessionToken: vi.fn(() => null),
}));

const wrap = (ui) =>
  render(
    <ToastProvider>
      <TimerProvider>{ui}</TimerProvider>
    </ToastProvider>
  );

const seedAgenda = (items) => localStorage.setItem('toastmaster_agenda', JSON.stringify(items));
const seedReports = (items) => localStorage.setItem('toastmaster_reports', JSON.stringify(items));

beforeEach(() => {
  localStorage.clear();
  resetFlagsForTests();
  resetEntitlementForTests();
  resetClubForTests();
});

describe('the new-look Agenda tab', () => {
  it('offers the paste and the add when there is no agenda', () => {
    wrap(<AgendaTabB />);
    expect(screen.getByText('No speakers yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    const sheet = screen.getByRole('dialog', { name: 'Paste agenda' });
    // One box for every format (#111): no format tabs to pick from.
    expect(within(sheet).getAllByRole('textbox')).toHaveLength(1);
    expect(within(sheet).queryByRole('tab')).toBeNull();
    expect(within(sheet).getByRole('status')).toHaveTextContent('Nothing found yet.');
    expect(within(sheet).getByRole('button', { name: 'Add speakers' })).toBeDisabled();
  });

  it('shows the own times of a Custom speaker, and starts a new one on the saved times (#379)', () => {
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Custom: { green: 90, yellow: 120, red: 150, graceAfterRed: 15 } }));
    seedAgenda([{ id: 'c', name: 'Cy', role: 'Custom', rules: { green: 15, yellow: 30, red: 45, graceAfterRed: 15 }, completed: false }]);
    wrap(<AgendaTabB />);
    expect(screen.getByRole('button', { name: 'Put Cy on the timer' })).toHaveTextContent('Custom · 0:15 · 0:30 · 0:45');

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Role' }), { target: { value: 'Custom' } });
    expect(screen.getByRole('textbox', { name: 'Green' })).toHaveValue('1:30');
  });

  it('reads a table of roles and names and counts it before adding it', () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: '1st Speaker\tSarah Chen\n1st Evaluator\tEmily Brown' },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Found 2 speakers. 2 need a role: you pick it after import.');
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    const list = screen.getByRole('list', { name: 'Agenda' });
    expect(within(list).getByText('Sarah Chen')).toBeInTheDocument();
    expect(within(list).getByText('Emily Brown')).toBeInTheDocument();
  });

  it('adds nothing from a text it cannot tell the rows of, and offers each line as a speaker', () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: '6:30 PM  Call to order: Mike\n6:40 PM  Speech 1 by John Smith, 5 to 7 minutes' },
    });
    expect(screen.getByRole('status')).toHaveTextContent("We don't recognise this format.");
    expect(screen.getByRole('button', { name: 'Add speakers' })).toBeDisabled();
    // AI import is not released here, so nothing about it shows.
    expect(screen.queryByRole('button', { name: /upload a photo or file/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));
    expect(within(screen.getByRole('list', { name: 'Agenda' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('steps aside for the Upgrade dialog, and comes back with the pasted text', async () => {
    setFlags({ pro: true, agenda_ai: true, new_look: true });
    setEntitlement({ plan: 'free', entitled: false });
    const pasted = '6:40 PM  Speech 1 by John Smith, 5 to 7 minutes';
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), { target: { value: pasted } });

    fireEvent.click(screen.getByRole('button', { name: 'See Pro' }));

    expect(await screen.findByRole('dialog', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    // The sheet is not under it: Escape here used to close the sheet and wipe the text.
    expect(screen.queryByRole('dialog', { name: 'Paste agenda' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close upgrade' }));

    expect(screen.getByRole('dialog', { name: 'Paste agenda' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Agenda text' })).toHaveValue(pasted);
  });

  it('shows the AI read and the upload to a Pro plan once AI import is released', async () => {
    setFlags({ pro: true, agenda_ai: true, new_look: true });
    setEntitlement({ plan: 'pro', entitled: true });
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ items: [{ name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' }], via: 'ai', provider: 'workers-ai' }))
    );
    vi.stubGlobal('fetch', fetchMock);
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    expect(screen.getByRole('button', { name: 'Upload a photo or file' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: '6:40 PM  Speech 1 by John Smith, 5 to 7 minutes' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    expect(await screen.findByText(/AI found 1 speaker/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 speaker' }));
    expect(within(screen.getByRole('list', { name: 'Agenda' })).getByText('John Smith')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('counts a one-per-line paste before adding it, and leaves an unknown role for a pick', () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: 'Ana (Ice Breaker)\nAlex (Table Topics)' },
    });
    expect(screen.getByText(/Found 2 speakers/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    const list = screen.getByRole('list', { name: 'Agenda' });
    expect(within(list).getByText('Ana')).toBeInTheDocument();
    expect(screen.getByText(/1 row needs a role/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Pick a role for Alex' }), { target: { value: 'Table Topics Speech' } });
    expect(screen.queryByText(/row needs a role/)).toBeNull();
  });

  it('creates the roles a paste names that the user lacks, in the sheet, before adding (#241)', () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: 'Ana (Ice Breaker)\nPriya (Grammarian, 2-3 min)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create this role' }));

    const sheet = screen.getByRole('dialog', { name: 'Create roles' });
    expect(within(sheet).getByRole('textbox', { name: 'Green for Grammarian' })).toHaveValue('2:00');
    // The sheet look: Back first.
    expect(within(sheet).getAllByRole('button').map((button) => button.textContent).slice(-2)).toEqual(['Back', 'Create roles']);
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create 1 role' }));

    return screen.findByRole('dialog', { name: 'Paste agenda' }).then(() => {
      expect(screen.getByText('Found 2 speakers.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
      expect(screen.queryByText(/row needs a role/)).toBeNull();
    });
  });

  it('creates them from the "rows need a role" banner too (#241)', async () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste your agenda' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Agenda text' }), {
      target: { value: 'Ana (Ice Breaker)\nPriya (Grammarian)\nLi (Grammarian)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 speakers' }));
    expect(screen.getByText(/2 rows need a role/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create this role' }));
    const sheet = screen.getByRole('dialog', { name: 'Create roles' });
    expect(within(sheet).getByText('2 rows')).toBeInTheDocument();
    expect(within(sheet).getByText('Check the times: the agenda gives no length')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create 1 role' }));

    expect(await screen.findByText('Created Grammarian')).toBeInTheDocument();
    expect(screen.queryByText(/row needs a role/)).toBeNull();
  });

  it('adds a speaker from the sheet with the role\'s times shown', () => {
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a speaker' }));
    const sheet = screen.getByRole('dialog', { name: 'Add speaker' });
    expect(within(sheet).getByRole('button', { name: 'Add to agenda' })).toBeDisabled();
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Name' }), { target: { value: 'Priya' } });
    fireEvent.change(within(sheet).getByRole('combobox', { name: 'Role' }), { target: { value: 'Ice Breaker' } });
    expect(within(sheet).getByText('Green 4:00')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add to agenda' }));
    expect(within(screen.getByRole('list', { name: 'Agenda' })).getByText('Priya')).toBeInTheDocument();
  });

  it('puts a speaker on the timer, but not one that needs a role', () => {
    seedAgenda([
      { id: 'a1', name: 'Bob', role: 'Ice Breaker', completed: false },
      { id: 'a2', name: 'Alex', role: 'Table Topics Master', completed: false },
    ]);
    const onSwitchToLive = vi.fn();
    wrap(<AgendaTabB onSwitchToLive={onSwitchToLive} />);
    fireEvent.click(screen.getByRole('button', { name: 'Alex: pick a role first' }));
    expect(onSwitchToLive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Put Bob on the timer' }));
    expect(onSwitchToLive).toHaveBeenCalled();
  });

  it('asks before clearing the agenda', () => {
    seedAgenda([{ id: 'a1', name: 'Bob', role: 'Ice Breaker', completed: false }]);
    wrap(<AgendaTabB />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the agenda' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear the agenda' }).slice(-1)[0]);
    expect(screen.getByText('No speakers yet')).toBeInTheDocument();
  });
});

describe('the new-look Report tab', () => {
  it('sends an empty report back to the timer', () => {
    const onGoToTimer = vi.fn();
    wrap(<ReportTabB onGoToTimer={onGoToTimer} />);
    expect(screen.getByText('No speeches timed yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to the timer' }));
    expect(onGoToTimer).toHaveBeenCalled();
  });

  it('lists each speech with its time, colour or over time, and comment', () => {
    seedReports([
      { speechId: 's1', name: 'Bob', role: 'Ice Breaker', duration: '05:42', color: 'yellow' },
      { speechId: 's2', name: 'Alex', role: 'Table Topics Speech', duration: '02:41', color: 'red', disqualified: true },
      { speechId: 's3', name: 'Sam', role: 'Speech Evaluation', duration: '01:12', color: 'blue', comments: 'Stopped early' },
    ]);
    wrap(<ReportTabB />);
    expect(screen.getByText('3 speeches · 1 over time')).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: 'Speeches timed' })).getAllByRole('listitem');
    // Capitalised by CSS; the text itself is the stored colour.
    expect(rows[0]).toHaveTextContent('BobIce Breaker05:42yellow');
    expect(rows[1]).toHaveTextContent('OVER TIME');
    expect(rows[2]).toHaveTextContent('“Stopped early”');
    expect(screen.getByText(/still talking past red/)).toBeInTheDocument();
  });

  it('copies the report as text', async () => {
    seedReports([{ speechId: 's1', name: 'Bob', role: 'Ice Breaker', duration: '05:42', color: 'yellow' }]);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    wrap(<ReportTabB />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Bob\tIce Breaker\t05:42\tyellow'));
  });

  describe('where the webview refuses navigator.clipboard, as Zoom does', () => {
    let copiedText;

    beforeEach(() => {
      copiedText = [];
      const writeText = vi.fn(async () => {
        throw new DOMException('denied', 'NotAllowedError');
      });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    });

    afterEach(() => {
      delete document.execCommand;
    });

    /** The "copy" command Ctrl+C runs: records the selection it would copy. */
    const allowCommand = (result) => {
      document.execCommand = vi.fn(() => {
        const el = document.activeElement;
        copiedText.push(el.value.slice(el.selectionStart, el.selectionEnd));
        return result;
      });
    };

    it('copies the report with the copy command instead', async () => {
      seedReports([{ speechId: 's1', name: 'Bob', role: 'Ice Breaker', duration: '05:42', color: 'yellow' }]);
      allowCommand(true);
      wrap(<ReportTabB />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
      });
      expect(copiedText).toHaveLength(1);
      expect(copiedText[0]).toContain('Bob\tIce Breaker\t05:42\tyellow');
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Copy the report' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    });

    it('opens the text already selected when the command is refused too', async () => {
      seedReports([{ speechId: 's1', name: 'Bob', role: 'Ice Breaker', duration: '05:42', color: 'yellow' }]);
      allowCommand(false);
      wrap(<ReportTabB />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
      });
      const sheet = screen.getByRole('dialog', { name: 'Copy the report' });
      expect(sheet).toHaveTextContent('Press Ctrl+C (⌘C on a Mac) to copy the selected text.');
      const text = within(sheet).getByRole('textbox', { name: 'Report text' });
      expect(text).toHaveFocus();
      expect(text.value).toContain('Bob\tIce Breaker\t05:42\tyellow');
      expect([text.selectionStart, text.selectionEnd]).toEqual([0, text.value.length]);
    });
  });

  it('pitches Pro only once it can be bought, and never to a Pro plan', () => {
    seedReports([{ speechId: 's1', name: 'Bob', role: 'Ice Breaker', duration: '05:42', color: 'yellow' }]);
    setFlags({ pro: false });
    setEntitlement({ plan: 'free' });
    const view = wrap(<ReportTabB />);
    expect(screen.queryByRole('button', { name: 'See Pro' })).toBeNull();
    view.unmount();

    act(() => setFlags({ pro: true }));
    wrap(<ReportTabB />);
    expect(screen.getByRole('button', { name: 'See Pro' })).toBeInTheDocument();
  });
});

describe('the Roles & timing rules sheet', () => {
  it('lists every role with its times, and opens one to edit', () => {
    wrap(<RulesSheet open onClose={() => {}} />);
    const sheet = screen.getByRole('dialog', { name: 'Roles & timing rules' });
    expect(within(sheet).getByRole('button', { name: /Ice Breaker\s*4:00 · 5:00 · 6:00/ })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: /Ice Breaker/ }));
    expect(within(sheet).getByLabelText('Green')).toHaveValue('4:00');
    expect(within(sheet).getByRole('button', { name: 'Remove Ice Breaker' })).toBeInTheDocument();
  });

  it('saves an edited time', async () => {
    const onClose = vi.fn();
    wrap(<RulesSheet open onClose={onClose} />);
    const sheet = screen.getByRole('dialog', { name: 'Roles & timing rules' });
    fireEvent.click(within(sheet).getByRole('button', { name: /Ice Breaker/ }));
    const green = within(sheet).getByLabelText('Green');
    fireEvent.change(green, { target: { value: '3:30' } });
    fireEvent.blur(green);
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));
    });
    expect(onClose).toHaveBeenCalled();
    const stored = JSON.parse(localStorage.getItem('toastmaster_role_rules') || '{}');
    expect(stored['Ice Breaker']?.green).toBe(210);
  });

  it('adds a role that opens for its name', () => {
    wrap(<RulesSheet open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add role' }));
    expect(screen.getByRole('textbox', { name: 'Role name' })).toBeInTheDocument();
  });
});
