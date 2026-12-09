// #160: the "Buy me a coffee" patron link on the hand-written HTML pages, which
// React never renders: the 14 pages in public/ (in their footer) and /support
// (apps/zoom-app/public/support.html, which has no footer). A thank-you only:
// a plain link to the Buy Me a Coffee page, in a new tab.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const PATRON_URL = 'https://buymeacoffee.com/shuhao';
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const SUPPORT_PAGE = path.resolve(__dirname, '../../zoom-app/public/support.html');
const pages = readdirSync(PUBLIC_DIR).filter((f) => f.endsWith('.html'));

const parse = (file) => new DOMParser().parseFromString(readFileSync(file, 'utf8'), 'text/html');
const coffeeLinks = (root) =>
  [...root.querySelectorAll('a')].filter((a) => a.textContent.replace(/\s+/g, ' ').trim() === 'Buy me a coffee');

function expectPatronLink(link) {
  expect(link, 'a "Buy me a coffee" link').toBeDefined();
  expect(link.getAttribute('href')).toBe(PATRON_URL);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
}

describe('"Buy me a coffee" on the static pages', () => {
  it('finds all 14 pages', () => {
    expect(pages).toHaveLength(14);
  });

  it.each(pages)('%s has it in its footer, opening in a new tab', (file) => {
    const footer = parse(path.join(PUBLIC_DIR, file)).querySelector('footer');
    expect(footer, 'a <footer>').not.toBeNull();
    expectPatronLink(coffeeLinks(footer)[0]);
  });

  it('/support has it, opening in a new tab', () => {
    expectPatronLink(coffeeLinks(parse(SUPPORT_PAGE).body)[0]);
  });
});
