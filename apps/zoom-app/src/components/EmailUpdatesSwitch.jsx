import { Mail } from 'lucide-react';
import { EMAIL_UPDATES_WORDING, EMAIL_UPDATES_WORDINGS } from '@toastmaster-timer/shared';

const WORDS = EMAIL_UPDATES_WORDINGS[EMAIL_UPDATES_WORDING];
const ITEM = 'flex w-full gap-2.5 px-3 text-left hover:bg-slate-50 focus:bg-slate-50 focus:outline-none';

/**
 * "Email me about new features", the last rows of the footer's Feedback menu: a
 * switch, off until the user turns it on, and "Learn more" with the full words
 * (EmailUpdatesModal). Pressing the switch leaves the menu open, so the answer
 * can be seen, and taken back.
 *
 * @param {{on: boolean, saving: boolean, onChange: (on: boolean) => void, onLearnMore: () => void}} props
 */
export default function EmailUpdatesSwitch({ on, saving, onChange, onLearnMore }) {
  return (
    <div role="group" aria-label="Email" className="mt-1 border-t border-gray-100 pt-1">
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        aria-disabled={saving}
        aria-label={WORDS.label}
        aria-describedby="email-updates-hint"
        onClick={() => !saving && onChange(!on)}
        className={`${ITEM} items-start pt-2.5 pb-1`}
      >
        <Mail className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-500" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-gray-900">{WORDS.label}</span>
          <span id="email-updates-hint" className="block text-xs text-gray-600">
            {WORDS.hint}
          </span>
        </span>
        <span
          aria-hidden="true"
          className={`relative mt-0.5 h-5 w-9 flex-shrink-0 rounded-full transition-colors ${on ? 'bg-blue-600' : 'bg-gray-400'} ${saving ? 'opacity-60' : ''}`}
        >
          <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
        </span>
      </button>
      <button type="button" role="menuitem" onClick={onLearnMore} className={`${ITEM} pt-1 pb-2.5 pl-[38px] text-xs text-blue-700 underline`}>
        Learn more
      </button>
    </div>
  );
}
