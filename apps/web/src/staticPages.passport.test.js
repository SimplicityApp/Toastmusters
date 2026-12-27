// The Speaker Passport link in the footer of the pages React does not render:
// the hand-written ones in public/, and the home page's own fallback in
// index.html, which visitors see until the app loads. Landing.test.jsx covers
// the footer React draws. Speaker Passport counts a visit only when `from` is
// exactly `timer`.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const PASSPORT_HREF = 'https://passport.toastmusters.com/?from=timer';
const WEB_DIR = path.resolve(__dirname, '..');
const pages = [
  'index.html',
  ...readdirSync(path.join(WEB_DIR, 'public')).filter((f) => f.endsWith('.html')).map((f) => `public/${f}`),
];

it.each(pages)('%s links to Speaker Passport once, in its footer', (file) => {
  const doc = new DOMParser().parseFromString(readFileSync(path.join(WEB_DIR, file), 'utf8'), 'text/html');
  const links = [...doc.querySelectorAll('a')].filter((a) => a.textContent.trim() === 'Speaker Passport');

  expect(links).toHaveLength(1);
  expect(links[0].getAttribute('href')).toBe(PASSPORT_HREF);
  expect(links[0].closest('footer'), 'in the <footer>').not.toBeNull();
});
