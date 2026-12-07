import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  BREAK_ROLE,
  BREAK_TRACKS,
  MyTrackError,
  addMyTrack,
  getSoundSettings,
  removeMyTrack,
  resetEntitlementForTests,
  resetFlagsForTests,
  resetSoundSettingsForTests,
  setEntitlement,
  setFlags,
  updateSoundSettings,
} from '@toastmaster-timer/shared';
import TimerSounds from './TimerSounds';
import SoundsModal from './SoundsModal';
import SoundsPanel from './SoundsPanel';
import { BreakMusicRow } from '../b/TimerPanels';
import { SOUNDS_LOCK_MESSAGES, soundEngine } from '../hooks/useSounds';

// The user's own tracks live in IndexedDB; here only the list in the settings
// matters, so adding and removing are stand-ins.
vi.mock('@toastmaster-timer/shared', async (importOriginal) => ({
  ...(await importOriginal()),
  addMyTrack: vi.fn(),
  removeMyTrack: vi.fn(),
  pruneMyTracks: vi.fn(async () => {}),
}));

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const timer = { tick: { currentStatus: 'blue', isRunning: false }, speaker: null };
vi.mock('../context/TimerContext', () => ({
  useTimerTick: () => timer.tick,
  useTimer: () => ({ currentSpeaker: timer.speaker }),
}));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

function setTimer(tick, speaker = timer.speaker) {
  timer.tick = { ...timer.tick, ...tick };
  timer.speaker = speaker;
}

beforeEach(() => {
  localStorage.clear();
  resetEntitlementForTests();
  resetFlagsForTests();
  resetSoundSettingsForTests();
  setTimer({ currentStatus: 'blue', isRunning: false }, { name: 'Ann', role: 'Standard Speech' });
  vi.spyOn(soundEngine, 'playCue').mockReturnValue(true);
  vi.spyOn(soundEngine, 'startMusic').mockReturnValue(true);
  vi.spyOn(soundEngine, 'stopMusic').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

/** Render, then walk the timer through statuses, re-rendering each step. */
function runThrough(statuses, { isRunning = true } = {}) {
  const view = render(<TimerSounds />);
  setTimer({ isRunning });
  view.rerender(<TimerSounds />);
  for (const currentStatus of statuses) {
    setTimer({ currentStatus });
    view.rerender(<TimerSounds />);
  }
  return view;
}

describe('the card-change chime', () => {
  it('chimes each card for a Pro user who turned it on', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    updateSoundSettings({ cues: true, volume: 0.5 });
    runThrough(['green', 'yellow', 'red']);
    expect(soundEngine.playCue.mock.calls).toEqual([
      ['green', 0.5, 'chime'],
      ['yellow', 0.5, 'chime'],
      ['red', 0.5, 'chime'],
    ]);
  });

  it('stays quiet when turned off', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    runThrough(['green', 'yellow']);
    expect(soundEngine.playCue).not.toHaveBeenCalled();
  });

  it('stays quiet for a free user, even with the setting saved on', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement({ plan: 'free' });
    updateSoundSettings({ cues: true });
    runThrough(['green']);
    expect(soundEngine.playCue).not.toHaveBeenCalled();
  });

  it('stays quiet for a Pro plan while pro is unreleased', () => {
    setFlags({ sounds: true, pro: false });
    setEntitlement(PRO);
    updateSoundSettings({ cues: true });
    runThrough(['green']);
    expect(soundEngine.playCue).not.toHaveBeenCalled();
  });

  it('stays quiet while the flag is off', () => {
    setFlags({ sounds: false });
    setEntitlement(PRO);
    updateSoundSettings({ cues: true });
    runThrough(['green']);
    expect(soundEngine.playCue).not.toHaveBeenCalled();
  });

  it('says the colour instead when the voice is chosen', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    updateSoundSettings({ cues: true, cueStyle: 'voice', volume: 0.5 });
    runThrough(['green', 'yellow', 'red']);
    expect(soundEngine.playCue.mock.calls).toEqual([
      ['green', 0.5, 'voice'],
      ['yellow', 0.5, 'voice'],
      ['red', 0.5, 'voice'],
    ]);
  });

  it('does not chime on a reset back to blue', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    updateSoundSettings({ cues: true });
    runThrough(['green', 'blue']);
    expect(soundEngine.playCue).toHaveBeenCalledTimes(1);
  });
});

describe('break music', () => {
  beforeEach(() => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    updateSoundSettings({ music: true });
  });

  it('plays while a break runs and stops at 00:00', () => {
    setTimer({}, { name: '', role: BREAK_ROLE });
    const view = runThrough(['green']);
    expect(soundEngine.startMusic).toHaveBeenCalledWith(
      { key: 'music-box', trackIds: ['music-box'], shuffle: false },
      expect.any(Number),
    );
    soundEngine.stopMusic.mockClear();
    setTimer({ currentStatus: 'red' });
    view.rerender(<TimerSounds />);
    expect(soundEngine.stopMusic).toHaveBeenCalled();
  });

  it('shuffles every track, the user\'s own included, when shuffle is on', () => {
    updateSoundSettings({ shuffle: true, myTracks: [{ id: 'mine-1', name: 'Club song' }] });
    setTimer({}, { name: '', role: BREAK_ROLE });
    runThrough(['green']);
    expect(soundEngine.startMusic).toHaveBeenCalledWith(
      expect.objectContaining({ shuffle: true, trackIds: [...BREAK_TRACKS.map((t) => t.id), 'mine-1'] }),
      expect.any(Number),
    );
  });

  it('does not restart the music on a re-render', () => {
    setTimer({}, { name: '', role: BREAK_ROLE });
    const view = runThrough(['green', 'yellow']);
    view.rerender(<TimerSounds />);
    expect(soundEngine.startMusic).toHaveBeenCalledTimes(1);
  });

  it('does not play for a speech', () => {
    runThrough(['green']);
    expect(soundEngine.startMusic).not.toHaveBeenCalled();
  });

  it('stops when the break is paused', () => {
    setTimer({}, { name: '', role: BREAK_ROLE });
    const view = runThrough(['green']);
    soundEngine.stopMusic.mockClear();
    setTimer({ isRunning: false });
    view.rerender(<TimerSounds />);
    expect(soundEngine.stopMusic).toHaveBeenCalled();
  });
});

describe('the Sounds modal', () => {
  it('lets a Pro user turn the chime on', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    render(<SoundsModal isOpen onClose={() => {}} />);
    const chime = screen.getByRole('checkbox', { name: /sound when the card changes/i });
    expect(chime).not.toBeChecked();
    fireEvent.click(chime);
    expect(chime).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /play the yellow sound/i }));
    expect(soundEngine.playCue).toHaveBeenCalledWith('yellow', expect.any(Number), 'chime');
  });

  it('locks the controls for a free user and says why', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement({ plan: 'free' });
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.getByText(/sounds are a pro feature/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Locked')).toBeInTheDocument();
    expect(document.querySelector('[data-tooltip]')).toHaveAttribute(
      'data-tooltip',
      'Sounds are a Pro feature. Upgrade to Pro to use them.',
    );
  });

  it('opens locked for a Pro user while sounds are unreleased, without selling Pro', () => {
    setFlags({ sounds: false, pro: true });
    setEntitlement(PRO);
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.getByText('Hold tight! Sounds are coming soon.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
  });

  it('tells a Pro plan sounds are coming while pro itself is unreleased', () => {
    setFlags({ sounds: false, pro: false });
    setEntitlement(PRO);
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.getByText('Hold tight! Sounds are coming soon.')).toBeInTheDocument();
    expect(screen.queryByText(/sounds are a pro feature/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
  });

  // Production before the launch: `sounds` released, `pro` not. Nobody can buy
  // Pro yet, so nobody is told it is a Pro feature.
  it('tells a free user sounds are coming while sounds are on and pro is off', () => {
    setFlags({ sounds: true, pro: false });
    setEntitlement({ plan: 'free' });
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.getByText('Hold tight! Sounds are coming soon.')).toBeInTheDocument();
    expect(screen.queryByText(/sounds are a pro feature/i)).toBeNull();
    expect(screen.getByLabelText('Locked')).toBeInTheDocument();
    expect(document.querySelector('[data-tooltip]')).toHaveAttribute(
      'data-tooltip',
      'Hold tight! Sounds are coming soon.',
    );
  });

  it('shows no lock to a Pro user once sounds are released', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.queryByLabelText('Locked')).toBeNull();
    expect(document.querySelector('[data-tooltip]')).toBeNull();
  });

  it('shows no lock before the flag and plan answers arrive', () => {
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.queryByLabelText('Locked')).toBeNull();
  });

  it('offers no Upgrade link while Pro is unreleased', () => {
    setFlags({ sounds: true, pro: false });
    setEntitlement({ plan: 'free' });
    render(<SoundsModal isOpen onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
  });

  it('stops a music preview on close', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    const onClose = vi.fn();
    render(<SoundsModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /preview music/i }));
    expect(soundEngine.startMusic).toHaveBeenCalled();
    act(() => fireEvent.click(screen.getByRole('button', { name: /close/i })));
    expect(soundEngine.stopMusic).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

// The dialog's body on its own, as design B's Sounds sheet shows it.
describe('the Sounds panel', () => {
  it('shows the same lock without the dialog around it', () => {
    setFlags({ sounds: true, pro: false });
    setEntitlement({ plan: 'free' });
    render(<SoundsPanel />);
    expect(screen.getByText(SOUNDS_LOCK_MESSAGES.unreleased)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /sound when the card changes/i })).toBeDisabled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stops a music preview when it goes away', () => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    const view = render(<SoundsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /preview music/i }));
    soundEngine.stopMusic.mockClear();
    view.unmount();
    expect(soundEngine.stopMusic).toHaveBeenCalled();
  });
});

describe('the card change sound', () => {
  beforeEach(() => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
  });

  it('switches from the chime to the voice, and lets you hear it', () => {
    render(<SoundsPanel />);
    expect(screen.getByRole('radio', { name: 'Chime' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/one soft note at green/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Voice' }));
    expect(getSoundSettings().cueStyle).toBe('voice');
    expect(screen.getByRole('radio', { name: 'Voice' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/says “green”, “yellow, yellow”, then “red, red, red”/i)).toBeInTheDocument();
    expect(soundEngine.playCue).toHaveBeenLastCalledWith('green', expect.any(Number), 'voice');
    fireEvent.click(screen.getByRole('button', { name: /play the red sound/i }));
    expect(soundEngine.playCue).toHaveBeenLastCalledWith('red', expect.any(Number), 'voice');
  });

  it('says so when this computer has no voice, and chimes instead', () => {
    vi.spyOn(soundEngine, 'canSpeak').mockReturnValue(false);
    updateSoundSettings({ cueStyle: 'voice' });
    render(<SoundsPanel />);
    expect(screen.getByText(/has no voice to speak with, so it chimes instead/)).toBeInTheDocument();
  });

  it('says nothing about it where there is a voice', () => {
    vi.spyOn(soundEngine, 'canSpeak').mockReturnValue(true);
    updateSoundSettings({ cueStyle: 'voice' });
    render(<SoundsPanel />);
    expect(screen.queryByText(/has no voice to speak with/)).toBeNull();
  });
});

describe('break music choices', () => {
  beforeEach(() => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    addMyTrack.mockReset();
    removeMyTrack.mockReset();
  });

  it('lists every built-in track to pick from', () => {
    render(<SoundsPanel />);
    const select = screen.getByRole('combobox', { name: 'Break music' });
    expect([...select.options].map((o) => o.textContent)).toEqual(BREAK_TRACKS.map((t) => t.label));
    fireEvent.change(select, { target: { value: 'garden-waltz' } });
    expect(getSoundSettings().track).toBe('garden-waltz');
    fireEvent.click(screen.getByRole('button', { name: /preview music/i }));
    expect(soundEngine.startMusic).toHaveBeenCalledWith(
      { key: 'garden-waltz', trackIds: ['garden-waltz'], shuffle: false },
      expect.any(Number),
    );
  });

  it('switches between one track and shuffle', () => {
    render(<SoundsPanel />);
    fireEvent.click(screen.getByRole('radio', { name: 'Shuffle' }));
    expect(getSoundSettings().shuffle).toBe(true);
    expect(screen.queryByRole('combobox', { name: 'Break music' })).toBeNull();
    expect(screen.getByText(`All ${BREAK_TRACKS.length} tracks, built-in and your own, in a random order.`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /preview music/i }));
    expect(soundEngine.startMusic).toHaveBeenCalledWith(expect.objectContaining({ shuffle: true }), expect.any(Number));
    fireEvent.click(screen.getByRole('radio', { name: 'One track' }));
    expect(getSoundSettings().shuffle).toBe(false);
    expect(screen.getByRole('combobox', { name: 'Break music' })).toBeInTheDocument();
  });

  it('offers Next while a shuffle preview plays, and says what is on', () => {
    let playing = null;
    vi.spyOn(soundEngine, 'getNowPlaying').mockImplementation(() => playing);
    soundEngine.startMusic.mockImplementation(() => {
      playing = { trackId: 'lofi-chill' };
      return true;
    });
    soundEngine.stopMusic.mockImplementation(() => {
      playing = null;
    });
    vi.spyOn(soundEngine, 'skipTrack').mockImplementation(() => {});
    updateSoundSettings({ shuffle: true });
    const view = render(<SoundsPanel />);
    expect(screen.queryByRole('button', { name: 'Next track' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /preview music/i }));
    view.rerender(<SoundsPanel />);
    expect(screen.getByText('Now: Lo-fi chill')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    expect(soundEngine.skipTrack).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    view.rerender(<SoundsPanel />);
    expect(screen.queryByRole('button', { name: 'Next track' })).toBeNull();
  });

  it('adds the user\'s own music and picks it', async () => {
    addMyTrack.mockImplementation(async () => {
      const track = { id: 'mine-1', name: 'Club song' };
      updateSoundSettings({ myTracks: [...getSoundSettings().myTracks, track] });
      return track;
    });
    render(<SoundsPanel />);
    const file = new File(['ID3'], 'Club song.mp3', { type: 'audio/mpeg' });
    fireEvent.change(screen.getByTestId('my-music-input'), { target: { files: [file] } });
    expect(addMyTrack).toHaveBeenCalledWith(file);
    await waitFor(() => expect(getSoundSettings().track).toBe('mine-1'));
    expect(screen.getByRole('list', { name: 'Your music' })).toHaveTextContent('Club song');
    const select = screen.getByRole('combobox', { name: 'Break music' });
    expect(select).toHaveValue('mine-1');
    expect(screen.getByRole('group', { name: 'Your music' })).toBeInTheDocument();
  });

  it('says why a file was refused', async () => {
    addMyTrack.mockRejectedValue(new MyTrackError('too-big'));
    render(<SoundsPanel />);
    fireEvent.change(screen.getByTestId('my-music-input'), {
      target: { files: [new File(['x'], 'long.wav', { type: 'audio/wav' })] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is over 20 MB.');
    expect(getSoundSettings().myTracks).toEqual([]);
  });

  it('removes a track', () => {
    updateSoundSettings({ myTracks: [{ id: 'mine-1', name: 'Club song' }], track: 'mine-1' });
    render(<SoundsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Club song' }));
    expect(removeMyTrack).toHaveBeenCalledWith('mine-1');
  });

  it('stops taking tracks at ten', () => {
    updateSoundSettings({
      myTracks: Array.from({ length: 10 }, (_, i) => ({ id: `mine-${i}`, name: `Song ${i}` })),
    });
    render(<SoundsPanel />);
    expect(screen.getByRole('button', { name: /add your music/i })).toBeDisabled();
    expect(screen.getByText(/the most you can keep/i)).toBeInTheDocument();
  });

  it('cannot add music while sounds are locked', () => {
    setEntitlement({ plan: 'free' });
    render(<SoundsPanel />);
    expect(screen.getByRole('button', { name: /add your music/i })).toBeDisabled();
    expect(screen.getByTestId('my-music-input')).toBeDisabled();
  });
});

// Design B's line under the timer card while a break plays music.
describe('the break music row', () => {
  beforeEach(() => {
    setFlags({ sounds: true, pro: true });
    setEntitlement(PRO);
    updateSoundSettings({ music: true });
  });

  it('names the track playing now', () => {
    updateSoundSettings({ myTracks: [{ id: 'mine-1', name: 'Club song' }], track: 'mine-1' });
    vi.spyOn(soundEngine, 'getNowPlaying').mockReturnValue({ trackId: 'mine-1' });
    render(<BreakMusicRow isRunning role={BREAK_ROLE} />);
    expect(screen.getByText('Break music', { exact: true })).toBeInTheDocument();
    expect(screen.getByTestId('break-music-track')).toHaveTextContent('Club song');
    expect(screen.queryByRole('button', { name: 'Next track' })).toBeNull();
  });

  it('skips to the next track when shuffling', () => {
    updateSoundSettings({ shuffle: true });
    vi.spyOn(soundEngine, 'getNowPlaying').mockReturnValue({ trackId: 'lofi-chill' });
    vi.spyOn(soundEngine, 'skipTrack').mockImplementation(() => {});
    render(<BreakMusicRow isRunning role={BREAK_ROLE} />);
    expect(screen.getByTestId('break-music-track')).toHaveTextContent('Lo-fi chill');
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    expect(soundEngine.skipTrack).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop music' }));
    expect(screen.getByText('Break music stopped')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next track' })).toBeNull();
  });
});
