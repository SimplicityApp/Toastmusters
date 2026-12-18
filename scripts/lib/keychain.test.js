import { describe, it, expect, vi } from 'vitest';
import { KEYCHAIN_SERVICES, keychainSecret, keysFor } from './keychain.mjs';

/** A `security` stand-in holding the items given. */
function fakeSecurity(items) {
  return vi.fn((cmd, args) => {
    const service = args[args.indexOf('-s') + 1];
    const account = args[args.indexOf('-a') + 1];
    const value = items[`${service}/${account}`];
    return value === undefined ? { status: 44, stdout: '', stderr: 'not found' } : { status: 0, stdout: `${value}\n`, stderr: '' };
  });
}

describe('keychainSecret', () => {
  it("reads one item's value with security, by service and account", () => {
    const run = fakeSecurity({ 'svc/production': 'secret-value' });
    expect(keychainSecret('svc', 'production', { run, platform: 'darwin' })).toBe('secret-value');
    expect(run.mock.calls[0]).toEqual(['security', ['find-generic-password', '-s', 'svc', '-a', 'production', '-w'], { encoding: 'utf8' }]);
  });

  it('finds nothing for a missing item, off a Mac, or when security cannot run', () => {
    expect(keychainSecret('svc', 'dev', { run: fakeSecurity({}), platform: 'darwin' })).toBe('');
    const run = fakeSecurity({ 'svc/dev': 'x' });
    expect(keychainSecret('svc', 'dev', { run, platform: 'linux' })).toBe('');
    expect(run).not.toHaveBeenCalled();
    expect(keychainSecret('svc', 'dev', { run: () => { throw new Error('ENOENT'); }, platform: 'darwin' })).toBe('');
  });
});

describe('keysFor', () => {
  const items = {
    [`${KEYCHAIN_SERVICES.signingKey}/production`]: 'sign-prod',
    [`${KEYCHAIN_SERVICES.apiKey}/production`]: 're_prod',
    [`${KEYCHAIN_SERVICES.signingKey}/dev`]: 'sign-dev',
  };

  it("takes each key from the Keychain item for the environment", () => {
    const options = { run: fakeSecurity(items), platform: 'darwin' };
    expect(keysFor('production', {}, options)).toEqual({ signingKey: 'sign-prod', apiKey: 're_prod', from: { signingKey: 'keychain', apiKey: 'keychain' } });
    expect(keysFor('dev', {}, options)).toEqual({ signingKey: 'sign-dev', apiKey: '', from: { signingKey: 'keychain', apiKey: 'none' } });
  });

  it('lets an environment variable win over the Keychain', () => {
    const options = { run: fakeSecurity(items), platform: 'darwin' };
    const keys = keysFor('production', { RESEND_API_KEY: ' re_env ' }, options);
    expect(keys).toMatchObject({ apiKey: 're_env', signingKey: 'sign-prod', from: { apiKey: 'environment', signingKey: 'keychain' } });
  });
});
