/**
 * The announcement email's keys from the macOS login Keychain, so the send
 * command and the control page find them without anyone pasting them.
 *
 * One item per key and environment: service `toastmusters-unsubscribe-signing-key`
 * or `toastmusters-resend-api-key`, account `production` or `dev`. Add or
 * replace one with (it asks for the value, hidden):
 *
 *   security add-generic-password -U -a production -s toastmusters-resend-api-key -w
 *
 * An environment variable of the same key wins over the Keychain. On other
 * systems, or when the item is missing, this finds nothing and the key is
 * typed into the page or set in the environment as before.
 */

import { spawnSync } from 'node:child_process';

export const KEYCHAIN_SERVICES = Object.freeze({
  signingKey: 'toastmusters-unsubscribe-signing-key',
  apiKey: 'toastmusters-resend-api-key',
});

/** One Keychain item's value, or '' when there is none. Never throws. */
export function keychainSecret(service, account, { run = spawnSync, platform = process.platform } = {}) {
  if (platform !== 'darwin') return '';
  try {
    const result = run('security', ['find-generic-password', '-s', service, '-a', account, '-w'], { encoding: 'utf8' });
    return result?.status === 0 ? String(result.stdout ?? '').trim() : '';
  } catch {
    return '';
  }
}

/**
 * The signing key and the Resend key for an environment: the environment
 * variable when it is set, else the Keychain item.
 *
 * @returns {{signingKey: string, apiKey: string, from: {signingKey: string, apiKey: string}}}
 */
export function keysFor(envName, env = process.env, options = {}) {
  const pick = (variable, service) => {
    const fromEnv = (env[variable] ?? '').trim();
    if (fromEnv) return [fromEnv, 'environment'];
    const fromKeychain = keychainSecret(service, envName, options);
    return fromKeychain ? [fromKeychain, 'keychain'] : ['', 'none'];
  };
  const [signingKey, signingFrom] = pick('UNSUBSCRIBE_SIGNING_KEY', KEYCHAIN_SERVICES.signingKey);
  const [apiKey, apiFrom] = pick('RESEND_API_KEY', KEYCHAIN_SERVICES.apiKey);
  return { signingKey, apiKey, from: { signingKey: signingFrom, apiKey: apiFrom } };
}
