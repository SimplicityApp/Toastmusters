import { lazy, Suspense, useState } from 'react';
import { Lock } from 'lucide-react';
import { useEntitlement } from '../hooks/useEntitlement';
import { useFlag } from '../hooks/useFlag';

const UpgradeModal = lazy(() => import('./UpgradeModal'));

/**
 * A Pro feature a free user can see but not use (owner, 2026-12-09: "non pro
 * users can see what's there for pro users but they cannot use them"): a lock,
 * one line on what it does, and See Pro, which opens the upgrade.
 *
 * Shown only where Pro can be bought and the plan is known to be free: while
 * `pro` is dark, or until both answers are in, it renders nothing, so a Pro user
 * never sees a lock that is about to go away. The caller decides where the
 * feature would be (no club yet, no archive on); this decides who sees it.
 *
 * @param {{
 *   children: React.ReactNode,
 *   source: string,
 *   testId?: string,
 *   tone?: 'today'|'b',
 * }} props - `source` names the place for the upgrade's analytics
 */
export default function ProLockedNote({ children, source, testId, tone = 'today' }) {
  const { isPro, known } = useEntitlement();
  const { enabled: proEnabled, known: flagsKnown } = useFlag('pro');
  const [showUpgrade, setShowUpgrade] = useState(false);
  if (!known || !flagsKnown || !proEnabled || isPro) return null;

  const box =
    tone === 'b'
      ? 'flex items-center gap-2.5 rounded-xl bg-slate-50 px-3 py-2.5 text-xs leading-relaxed text-slate-600'
      : 'flex items-center gap-2.5 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600';

  return (
    <>
      <div className={box} data-testid={testId} data-locked="true">
        <Lock className="h-4 w-4 flex-shrink-0 text-gray-500" aria-hidden="true" />
        <span className="min-w-0 flex-1">{children}</span>
        <button
          type="button"
          onClick={() => setShowUpgrade(true)}
          className="flex-shrink-0 font-semibold text-blue-600 hover:underline"
        >
          See Pro
        </button>
      </div>
      {showUpgrade && (
        <Suspense fallback={null}>
          <UpgradeModal isOpen={showUpgrade} onClose={() => setShowUpgrade(false)} source={source} />
        </Suspense>
      )}
    </>
  );
}
