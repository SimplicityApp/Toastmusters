import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { entrySource } from './utils/entrySource';

// The static pages' analytics (public/site-analytics.js) remember the link
// that brought a visitor under the same key and rules as the React pages, so
// an email that lands on /pro still counts at checkout on /account.
const script = readFileSync(resolve(__dirname, '../public/site-analytics.js'), 'utf8');

function runOn(search) {
  window.history.replaceState(null, '', `/pro${search}`);
  // eslint-disable-next-line no-new-func
  new Function(script)();
}

describe('site-analytics.js entry source', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('remembers ?source= where the React pages will read it', () => {
    runOn('?source=email_pro_launch#offer');
    expect(entrySource()).toBe('email_pro_launch');
  });

  it('falls back to utm_campaign, and keeps only a slug', () => {
    runOn('?utm_source=newsletter&utm_campaign=2027-01-pro-launch');
    expect(entrySource()).toBe('2027-01-pro-launch');

    localStorage.clear();
    runOn('?source=pat%40club.example');
    expect(entrySource()).toBeNull();
  });
});
