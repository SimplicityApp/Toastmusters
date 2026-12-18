/**
 * Shown instead of the app for the second or so it takes, on a device's first
 * open at the new address, to bring the user's settings over from the old one
 * (utils/settingsMove.js). The page reloads into the app when they arrive, or
 * the app replaces this screen when there is nothing to bring.
 *
 * Neutral on purpose: every first open sees it, a new user or a guest too,
 * and for them there is nothing to bring.
 */
export default function SettingsMoveScreen() {
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-2 bg-white p-6 text-center"
      role="status"
      aria-live="polite"
      data-testid="settings-move-screen"
    >
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-gray-600" aria-hidden="true" />
      <p className="text-sm text-gray-600">One moment…</p>
    </div>
  );
}
