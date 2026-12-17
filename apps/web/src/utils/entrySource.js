/**
 * Which link brought this visitor to the website, kept for a week so a
 * purchase can be credited to it (`entry_source` on `account_page_viewed` and
 * `checkout_started`).
 *
 * A link names itself with `?source=` (`email_pro_launch`, `zoom_app`), or
 * with the usual `utm_campaign` / `utm_source`. The latest named link wins:
 * someone who read the launch email and came back through a search a few days
 * later is credited to the email; one who later followed another named link is
 * credited to that one. Only links from outside the site should carry it: a
 * link between our own pages would overwrite the one that brought them.
 *
 * The static pages (/pro, the guides) keep the same value under the same key
 * in public/site-analytics.js, so an email that lands on /pro still counts at
 * checkout on /account. Keep the two in step.
 *
 * Only a short slug is kept (letters, digits, `_ . -`), so nothing a link
 * carries can put an address or a name into analytics.
 */

export const ENTRY_SOURCE_KEY = 'tm_entry_source';
export const ENTRY_SOURCE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const SLUG = /^[a-z0-9][a-z0-9_.-]{0,47}$/;

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The source a URL's query string names, as a slug, or null. */
export function readEntrySource(search) {
  let params;
  try {
    params = new URLSearchParams(search || '');
  } catch {
    return null;
  }
  for (const key of ['source', 'utm_campaign', 'utm_source']) {
    const value = (params.get(key) || '').trim().toLowerCase();
    if (value) return SLUG.test(value) ? value : null;
  }
  return null;
}

/** Remember the source this page's URL names, if it names one. */
export function rememberEntrySource(search, { storage = browserStorage(), now = Date.now() } = {}) {
  const source = readEntrySource(search);
  if (!source || !storage) return null;
  try {
    storage.setItem(ENTRY_SOURCE_KEY, JSON.stringify({ source, at: now }));
  } catch {
    // Storage full or refused: attribution is a nicety.
  }
  return source;
}

/** The remembered source, or null when there is none or it is over a week old. */
export function entrySource({ storage = browserStorage(), now = Date.now() } = {}) {
  if (!storage) return null;
  try {
    const saved = JSON.parse(storage.getItem(ENTRY_SOURCE_KEY) || 'null');
    if (!saved || typeof saved.at !== 'number' || now - saved.at > ENTRY_SOURCE_MAX_AGE_MS) return null;
    return SLUG.test(saved.source) ? saved.source : null;
  } catch {
    return null;
  }
}
