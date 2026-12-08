import { Link } from 'react-router-dom'
import { X, Lock } from 'lucide-react'
import { updateSoundSettings } from '@toastmaster-timer/shared'
import { useEntitlement } from '../hooks/useEntitlement'
import { useFlag } from '../hooks/useFlag'
import { SOUNDS_LOCK_MESSAGES, soundEngine, useSoundSettings, useSoundsAccess } from '../hooks/useSounds'
import { trackEvent } from '../utils/posthog'

const CUE_BUTTONS = [
  { color: 'green', label: 'Green', className: 'bg-green-500 hover:bg-green-600' },
  { color: 'yellow', label: 'Yellow', className: 'bg-yellow-400 hover:bg-yellow-500' },
  { color: 'red', label: 'Red', className: 'bg-red-500 hover:bg-red-600' },
]

const CUE_STYLE_OPTIONS = [
  { value: 'chime', label: 'Chime' },
  { value: 'voice', label: 'Voice' },
]

const CUE_DESCRIPTIONS = {
  chime: 'One soft note at green, two at yellow, three at red.',
  voice: 'Says “Green”, “Yellow, yellow”, then “Red, red, red”, in this device’s voice.',
}

/**
 * Sound settings (Pro): the card-change cue (a chime or a voice) and its
 * volume. Break music is the Zoom app's; this timer has no Take a Break role.
 */
export default function SoundsModal({ isOpen, onClose }) {
  const settings = useSoundSettings()
  const { usable, lockReason } = useSoundsAccess()
  const { known } = useEntitlement()
  // The account page sells Pro, and stays dark until pro is released.
  const { enabled: proEnabled, known: flagsKnown } = useFlag('pro')

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg p-6 w-full max-w-md max-h-full overflow-y-auto">
        <div className="flex justify-between items-center mb-1">
          <h3 className="text-lg font-semibold flex items-center gap-2">
            Sounds
            {lockReason && <Lock className="h-4 w-4 text-gray-400" aria-label="Locked" />}
            <span className="text-[10px] font-semibold uppercase tracking-wide text-blue-700 bg-blue-50 rounded px-1.5 py-0.5">
              Pro
            </span>
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="text-sm text-gray-500 mb-4">
          For speakers who can&apos;t watch the card while they speak.
        </p>

        {lockReason && (
          <p className="flex items-start gap-2 text-sm text-gray-700 bg-blue-50 border border-blue-100 rounded-lg p-3 mb-4">
            <Lock className="h-4 w-4 mt-0.5 flex-shrink-0 text-gray-500" aria-hidden="true" />
            <span>
              {lockReason === 'pro' ? 'Sounds are a Pro feature.' : SOUNDS_LOCK_MESSAGES.unreleased}
              {lockReason === 'pro' && known && flagsKnown && proEnabled && (
                <>
                  {' '}
                  <Link to="/account" className="text-blue-600 hover:text-blue-700 underline">
                    Upgrade to Pro
                  </Link>{' '}
                  to turn them on.
                </>
              )}
            </span>
          </p>
        )}

        <fieldset
          disabled={!usable}
          title={lockReason ? SOUNDS_LOCK_MESSAGES[lockReason] : undefined}
          className={`space-y-4 ${usable ? '' : 'opacity-50 cursor-not-allowed'}`}
        >
          <div className="space-y-2">
            <label className={`flex items-start gap-2.5 ${usable ? 'cursor-pointer' : 'cursor-not-allowed'}`}>
              <input
                type="checkbox"
                checked={settings.cues}
                onChange={(e) => {
                  const on = e.target.checked
                  updateSoundSettings({ cues: on })
                  trackEvent('sound_settings_changed', { setting: 'cues', value: on })
                }}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 flex-shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className={`flex items-center gap-1 text-sm font-medium ${usable ? 'text-gray-900' : 'text-gray-400'}`}>
                  Sound when the card changes
                  {!usable && <Lock className="h-3 w-3" aria-hidden="true" />}
                </span>
                <span className={`block text-xs ${usable ? 'text-gray-500' : 'text-gray-400'}`}>
                  {CUE_DESCRIPTIONS[settings.cueStyle]}
                </span>
              </span>
            </label>
            <div className="pl-6">
              <div role="radiogroup" aria-label="Card change sound" className="inline-flex rounded-md border border-gray-300 bg-gray-50 p-0.5">
                {CUE_STYLE_OPTIONS.map(({ value, label }) => {
                  const picked = settings.cueStyle === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={picked}
                      onClick={() => {
                        if (picked) return
                        updateSoundSettings({ cueStyle: value })
                        trackEvent('sound_settings_changed', { setting: 'cueStyle', value })
                        soundEngine.playCue('green', settings.volume, value)
                      }}
                      className={`rounded px-2.5 py-0.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
                        picked ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              {settings.cueStyle === 'voice' && !soundEngine.canSpeak() && (
                <p className="mt-1 text-xs text-amber-700">This device has no voice to speak with, so it chimes instead.</p>
              )}
            </div>
            <div className="flex items-center gap-2 pl-6">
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

          <label className="block">
            <span className="block text-sm font-medium text-gray-900 mb-1">Volume</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={settings.volume}
              onChange={(e) => updateSoundSettings({ volume: Number(e.target.value) })}
              onPointerUp={() => soundEngine.playCue('green', settings.volume, settings.cueStyle)}
              className="w-full"
              aria-label="Volume"
            />
          </label>
        </fieldset>

        <p className="text-xs text-gray-500 mt-4">
          Sounds play from this device. In person, the room hears them. On a video call, share your
          computer&apos;s sound so the speaker does.
        </p>
      </div>
    </div>
  )
}
