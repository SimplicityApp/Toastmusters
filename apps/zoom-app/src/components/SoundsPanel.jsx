import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { Play, Square, Lock, SkipForward, Plus, Trash2, Music } from 'lucide-react';
import {
  BREAK_TRACKS,
  MAX_MY_TRACKS,
  MY_TRACK_ERRORS,
  MY_TRACK_PREFIX,
  MyTrackError,
  addMyTrack,
  breakPlaylist,
  breakTrackLabel,
  pruneMyTracks,
  removeMyTrack,
  updateSoundSettings,
} from '@toastmaster-timer/shared';
import { useEntitlement } from '../hooks/useEntitlement';
import { useFlag } from '../hooks/useFlag';
import { SOUNDS_LOCK_MESSAGES, soundEngine, useNowPlaying, useSoundSettings, useSoundsAccess } from '../hooks/useSounds';
import { trackEvent } from '../utils/posthog';
const UpgradeModal = lazy(() => import('./UpgradeModal'));

const CUE_BUTTONS = [
  { color: 'green', label: 'Green', className: 'bg-green-500 hover:bg-green-600' },
  { color: 'yellow', label: 'Yellow', className: 'bg-yellow-400 hover:bg-yellow-500' },
  { color: 'red', label: 'Red', className: 'bg-red-500 hover:bg-red-600' },
];

const CUE_STYLE_OPTIONS = [
  { value: 'chime', label: 'Chime' },
  { value: 'voice', label: 'Voice' },
];

const CUE_DESCRIPTIONS = {
  chime: 'One soft note at green, two at yellow, three at red.',
  voice: 'Says “Green”, “Yellow, yellow”, then “Red, red, red”, in this computer’s voice.',
};

const MUSIC_ORDER_OPTIONS = [
  { value: false, label: 'One track' },
  { value: true, label: 'Shuffle' },
];

// What the file dialog offers: audio by type, plus the usual extensions for
// systems that give a file no type.
const AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac,.webm';

function ToggleRow({ checked, onChange, title, description, locked }) {
  return (
    <label className={`flex items-start gap-2.5 ${locked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 flex-shrink-0"
      />
      <span className="min-w-0 flex-1">
        <span className={`flex items-center gap-1 text-sm font-medium ${locked ? 'text-gray-400' : 'text-gray-900'}`}>
          {title}
          {locked && <Lock className="h-3 w-3" aria-hidden="true" />}
        </span>
        <span className={`block text-xs ${locked ? 'text-gray-400' : 'text-gray-500'}`}>{description}</span>
      </span>
    </label>
  );
}

/** Two or three pills, one picked: a radio group in a small space. */
function Choice({ label, options, value, onChange }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-gray-300 bg-gray-50 p-0.5">
      {options.map((option) => {
        const picked = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={picked}
            onClick={() => !picked && onChange(option.value)}
            className={`rounded px-2.5 py-0.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
              picked ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The user's own break tracks: a list with Remove, and Add, which keeps the
 * file on this computer (musicLibrary.js).
 */
function MyMusic({ myTracks, nowPlaying, onAdded }) {
  const fileInputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const full = myTracks.length >= MAX_MY_TRACKS;

  // Files left behind by a removal that failed halfway.
  useEffect(() => {
    pruneMyTracks();
  }, []);

  const add = async (file) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const track = await addMyTrack(file);
      onAdded(track);
      trackEvent('music_track_added', { size_mb: Math.round(file.size / 1e5) / 10, type: file.type || 'unknown' });
    } catch (e) {
      const code = e instanceof MyTrackError ? e.code : 'storage';
      setError(MY_TRACK_ERRORS[code]);
      trackEvent('music_track_add_failed', { code });
    } finally {
      setBusy(false);
    }
  };

  const remove = (track) => {
    if (nowPlaying?.trackId === track.id) soundEngine.stopMusic();
    setError(null);
    removeMyTrack(track.id);
    trackEvent('music_track_removed');
  };

  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-medium text-gray-700">Your music</span>
      {myTracks.length > 0 && (
        <ul className="divide-y divide-gray-100 rounded-md border border-gray-200" aria-label="Your music">
          {myTracks.map((track) => (
            <li key={track.id} className="flex items-center gap-2 py-1 pl-2 pr-1">
              <Music className="h-3 w-3 flex-shrink-0 text-gray-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-xs text-gray-700" title={track.name}>
                {track.name}
              </span>
              <button
                type="button"
                onClick={() => remove(track)}
                className="flex-shrink-0 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-red-600"
                aria-label={`Remove ${track.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={busy || full}
        className="flex items-center gap-1 rounded-md border border-dashed border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-600 transition-colors hover:border-gray-400 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
        {busy ? 'Adding…' : 'Add your music'}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept={AUDIO_ACCEPT}
        className="hidden"
        data-testid="my-music-input"
        onChange={(e) => {
          add(e.target.files?.[0]);
          // The same file picked again later must fire change again.
          e.target.value = '';
        }}
      />
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      <p className="text-[11px] text-gray-500">
        {full
          ? `That's ${MAX_MY_TRACKS} tracks, the most you can keep. Remove one to add another.`
          : `Kept on this computer only, never uploaded. Up to ${MAX_MY_TRACKS} tracks, 20 MB each.`}
      </p>
    </div>
  );
}

/**
 * Sound settings (Pro): the card-change cue (a chime or a voice), break music
 * (one track or shuffle, built-in or the user's own), and volume. Opened only
 * while the timer is stopped, so previewing music here never fights a running
 * break for the speakers.
 *
 * The body of the Sounds dialog, without the dialog, so design B's Sounds
 * sheet (plan 13) shows the same controls and the same lock. Unmounting stops
 * a music preview.
 */
export default function SoundsPanel() {
  const settings = useSoundSettings();
  const nowPlaying = useNowPlaying();
  const { usable, lockReason } = useSoundsAccess();
  const { known } = useEntitlement();
  // The Upgrade link opens the purchase, which stays dark until pro is
  // released. Until then the note just says sounds are part of Pro.
  const { enabled: proEnabled, known: flagsKnown } = useFlag('pro');
  const [showUpgrade, setShowUpgrade] = useState(false);
  // While the panel is open the timer is stopped, so any music is the preview.
  const previewing = nowPlaying !== null;

  useEffect(() => () => soundEngine.stopMusic(), []);

  const change = (setting, value) => {
    updateSoundSettings({ [setting]: value });
    // An own track's id is random; say only that it was one.
    const reported = typeof value === 'string' && value.startsWith(MY_TRACK_PREFIX) ? 'mine' : value;
    (window.requestIdleCallback || setTimeout)(() => trackEvent('sound_settings_changed', { setting, value: reported }));
  };

  // A new selection plays from the start the next time Preview is pressed.
  const changeMusic = (setting, value) => {
    soundEngine.stopMusic();
    change(setting, value);
  };

  const togglePreview = () => {
    if (previewing) soundEngine.stopMusic();
    else soundEngine.startMusic(breakPlaylist(settings), settings.volume);
  };

  const trackCount = BREAK_TRACKS.length + settings.myTracks.length;

  return (
    <>
    {lockReason && (
      <p className="flex items-start gap-2 text-sm text-gray-700 bg-blue-50 border border-blue-100 rounded-lg p-3 mb-4">
        <Lock className="h-4 w-4 mt-0.5 flex-shrink-0 text-gray-500" aria-hidden="true" />
        <span>
          {lockReason === 'pro' ? 'Sounds are a Pro feature.' : SOUNDS_LOCK_MESSAGES.unreleased}
          {lockReason === 'pro' && known && flagsKnown && proEnabled && (
            <>
              {' '}
              <button
                type="button"
                onClick={() => setShowUpgrade(true)}
                className="text-blue-600 hover:text-blue-700 underline"
              >
                Upgrade to Pro
              </button>{' '}
              to turn them on.
            </>
          )}
        </span>
      </p>
    )}

    {/* The tooltip sits on a wrapper: a disabled fieldset's controls get no
        hover events of their own in most browsers. */}
    <div data-tooltip={lockReason ? SOUNDS_LOCK_MESSAGES[lockReason] : undefined}>
      <fieldset disabled={!usable} className={`space-y-4 ${usable ? '' : 'opacity-50 cursor-not-allowed'}`}>
        <div className="space-y-2">
          <ToggleRow
            checked={settings.cues}
            onChange={(on) => change('cues', on)}
            title="Sound when the card changes"
            locked={!usable}
            description={CUE_DESCRIPTIONS[settings.cueStyle]}
          />
          <div className="space-y-2 pl-6">
            <Choice
              label="Card change sound"
              options={CUE_STYLE_OPTIONS}
              value={settings.cueStyle}
              onChange={(style) => {
                change('cueStyle', style);
                soundEngine.playCue('green', settings.volume, style);
              }}
            />
            {settings.cueStyle === 'voice' && !soundEngine.canSpeak() && (
              <p className="text-xs text-amber-700">This computer has no voice to speak with, so it chimes instead.</p>
            )}
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">Test:</span>
              {CUE_BUTTONS.map(({ color, label, className }) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => soundEngine.playCue(color, settings.volume, settings.cueStyle)}
                  className={`px-2.5 py-1 rounded-md text-white text-xs font-medium transition-colors disabled:cursor-not-allowed ${className}`}
                  aria-label={`Play the ${label.toLowerCase()} sound`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <ToggleRow
            checked={settings.music}
            onChange={(on) => change('music', on)}
            title="Music during breaks"
            locked={!usable}
            description="Plays while Take a Break counts down, and stops at 00:00."
          />
          <div className="space-y-2 pl-6">
            <Choice
              label="Break music order"
              options={MUSIC_ORDER_OPTIONS}
              value={settings.shuffle}
              onChange={(shuffle) => changeMusic('shuffle', shuffle)}
            />
            {settings.shuffle ? (
              <p className="text-xs text-gray-500">
                All {trackCount} tracks, built-in and your own, in a random order.
              </p>
            ) : (
              <select
                value={settings.track}
                onChange={(e) => changeMusic('track', e.target.value)}
                className="block w-full max-w-[16rem] text-sm border border-gray-300 rounded-md px-2 py-1"
                aria-label="Break music"
              >
                <optgroup label="Built-in">
                  {BREAK_TRACKS.map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.label}
                    </option>
                  ))}
                </optgroup>
                {settings.myTracks.length > 0 && (
                  <optgroup label="Your music">
                    {settings.myTracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {track.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={togglePreview}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium transition-colors"
              >
                {previewing ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {previewing ? 'Stop' : 'Preview music'}
              </button>
              {previewing && settings.shuffle && (
                <button
                  type="button"
                  onClick={() => soundEngine.skipTrack()}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium transition-colors"
                  aria-label="Next track"
                >
                  <SkipForward className="h-3 w-3" aria-hidden="true" />
                  Next
                </button>
              )}
              {previewing && settings.shuffle && (
                <span className="min-w-0 truncate text-xs text-gray-500">
                  Now: {breakTrackLabel(nowPlaying.trackId, settings.myTracks)}
                </span>
              )}
            </div>
            <MyMusic
              myTracks={settings.myTracks}
              nowPlaying={nowPlaying}
              onAdded={(track) => {
                // A new track is what the user wants to hear: pick it, unless
                // shuffling, where it joins the mix.
                if (!settings.shuffle) changeMusic('track', track.id);
                else soundEngine.stopMusic();
              }}
            />
          </div>
        </div>

        <label className="block">
          <span className="block text-sm font-medium text-gray-900 mb-1">Volume</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={settings.volume}
            onChange={(e) => {
              const volume = Number(e.target.value);
              updateSoundSettings({ volume });
              soundEngine.setMusicVolume(volume);
            }}
            onPointerUp={() => !previewing && soundEngine.playCue('green', settings.volume, settings.cueStyle)}
            className="w-full"
            aria-label="Volume"
          />
        </label>
      </fieldset>
    </div>

    <p className="text-xs text-gray-500 mt-4">
      Sounds play on this computer only. For the speaker to hear them, share your computer&apos;s
      sound in Zoom (Share Screen, then Share sound), or in a hybrid meeting play them through the
      room&apos;s speakers.
    </p>

    {showUpgrade && (
      <Suspense fallback={null}>
        <UpgradeModal isOpen={showUpgrade} onClose={() => setShowUpgrade(false)} source="sounds" />
      </Suspense>
    )}
    </>
  );
}
