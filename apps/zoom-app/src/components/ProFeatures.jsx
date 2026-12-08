import { Clock, Cloud, FileText, Image, Trophy, Volume2 } from 'lucide-react';
import { clubPresetsLive } from '@toastmaster-timer/shared';
import { useFlag } from '../hooks/useFlag';
import { useSoundSettings } from '../hooks/useSounds';

/** What the Sounds row says it is set to now. */
export function soundsNote({ cues, cueStyle, music }) {
  const parts = [];
  if (cues) parts.push(cueStyle === 'voice' ? 'A voice at each card' : 'A chime at each card');
  if (music) parts.push('music in breaks');
  if (!parts.length) return 'Off: a chime, a voice or break music';
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * "What's in your Pro": each Pro feature, what it is set to on this device,
 * and an Open button that takes the panel to it (utils/panelRequests.js,
 * through `onOpen`). A feature still behind its release flag is left out,
 * the same way the panel leaves it out.
 *
 * @param {{
 *   onOpen: (part: 'sounds' | 'cards' | 'rules' | 'agenda' | 'poll') => void,
 *   clubName?: string | null,
 *   synced?: boolean,
 * }} props - `clubName` while Pro comes through a club; `synced` while the
 *   device is signed in, so settings follow the account
 */
export default function ProFeatures({ onOpen, clubName = null, synced = false }) {
  const { enabled: soundsOn } = useFlag('sounds');
  const { enabled: agendaAiOn } = useFlag('agenda_ai');
  const { enabled: pollsOn } = useFlag('polls');
  const sounds = useSoundSettings();
  const clubRules = clubName && clubPresetsLive();

  const rows = [
    soundsOn && { part: 'sounds', Icon: Volume2, title: 'Sounds', note: soundsNote(sounds) },
    {
      part: 'cards',
      Icon: Image,
      title: 'Your own cards',
      note: synced ? 'Your pictures, backed up for every computer' : 'Your pictures on the cards',
    },
    {
      part: 'rules',
      Icon: Clock,
      title: 'Timing rules',
      note: clubRules ? `${clubName}'s presets` : synced ? 'Yours, on every computer you sign in on' : 'Yours, on this computer',
    },
    agendaAiOn && {
      part: 'agenda',
      Icon: FileText,
      title: 'Agenda, read by AI',
      note: 'Paste an agenda, or upload a photo or a file',
    },
    pollsOn && {
      part: 'poll',
      Icon: Trophy,
      title: 'Meeting polls',
      note: 'Best Speaker and the other awards',
    },
  ].filter(Boolean);

  return (
    <section aria-labelledby="pro-features-title" data-testid="pro-features">
      <h4 id="pro-features-title" className="mb-1.5 text-xs font-medium uppercase tracking-wide text-gray-500">
        What&apos;s in your Pro
      </h4>
      <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
        {rows.map(({ part, Icon, title, note }) => (
          <li key={part} className="flex items-center gap-2.5 px-3 py-2">
            <Icon className="h-4 w-4 flex-shrink-0 text-amber-600" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-900">{title}</p>
              <p className="text-xs text-gray-500">{note}</p>
            </div>
            <button
              type="button"
              onClick={() => onOpen(part)}
              aria-label={`Open ${title}`}
              className="flex-shrink-0 rounded-md bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-200"
            >
              Open
            </button>
          </li>
        ))}
        {synced && (
          <li className="flex items-center gap-2.5 px-3 py-2">
            <Cloud className="h-4 w-4 flex-shrink-0 text-amber-600" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-900">Settings that follow you</p>
              <p className="text-xs text-gray-500">Saved with your Zoom account and kept in step on every computer</p>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}
