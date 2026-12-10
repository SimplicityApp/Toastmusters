import { Cloud, FileText, Image, Trophy, Users, Volume2 } from 'lucide-react';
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

/** People a club's Pro covers besides its owner (worker/club-places.js, CLUB_PLACES). */
export const CLUB_PLACES = 3;

/**
 * "What's in your Pro": what only Pro gives, what it is set to on this device,
 * and an Open button that takes the panel to it (utils/panelRequests.js,
 * through `onOpen`). A feature still behind its release flag is left out,
 * the same way the panel leaves it out.
 *
 * Timing rules are free on one computer, so they are not listed as a feature
 * of their own: what Pro adds to them is that they follow the account, and the
 * one "Follows you" row says that while signed in. Your own card sets are Pro
 * (owner, 2026-12-09), so they have a row; the own background shown between
 * speeches stays free and is not listed.
 * The club comes first. It needs no Open: joining or setting one up, and the
 * club's code, are on this same sheet just below.
 *
 * @param {{
 *   onOpen: (part: 'sounds' | 'cards' | 'agenda' | 'poll') => void,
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

  const rows = [
    clubName
      ? {
          key: 'club',
          Icon: Users,
          title: 'Your club',
          note: 'Shared timing presets, your club’s branding on cards and reports, and every meeting saved to its archive',
        }
      : {
          key: 'club',
          Icon: Users,
          title: 'Pro for your club',
          note: `Up to ${CLUB_PLACES} more people get Pro, with shared timing presets, your club’s branding and a meeting archive`,
        },
    soundsOn && { key: 'sounds', part: 'sounds', Icon: Volume2, title: 'Sounds', note: soundsNote(sounds) },
    {
      key: 'cards',
      part: 'cards',
      Icon: Image,
      title: 'Your own cards',
      note: 'Your own picture for each colour of the card',
    },
    agendaAiOn && {
      key: 'agenda',
      part: 'agenda',
      Icon: FileText,
      title: 'Agenda, read by AI',
      note: 'Paste an agenda, or upload a photo or a file',
    },
    pollsOn && {
      key: 'poll',
      part: 'poll',
      Icon: Trophy,
      title: 'Meeting polls',
      note: 'Best Speaker and the other awards',
    },
    synced && {
      key: 'sync',
      Icon: Cloud,
      title: 'Follows you to every computer',
      note: 'Timing rules, settings and your card pictures, saved with your Zoom account',
    },
  ].filter(Boolean);

  return (
    <section aria-labelledby="pro-features-title" data-testid="pro-features">
      <h4 id="pro-features-title" className="mb-1.5 text-xs font-medium uppercase tracking-wide text-gray-500">
        What&apos;s in your Pro
      </h4>
      <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
        {rows.map(({ key, part, Icon, title, note }) => (
          <li key={key} data-row={key} className="flex items-center gap-2.5 px-3 py-2">
            <Icon className="h-4 w-4 flex-shrink-0 text-amber-600" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-900">{title}</p>
              <p className="text-xs text-gray-500">{note}</p>
            </div>
            {part && (
              <button
                type="button"
                onClick={() => onOpen(part)}
                aria-label={`Open ${title}`}
                className="flex-shrink-0 rounded-md bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-200"
              >
                Open
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
