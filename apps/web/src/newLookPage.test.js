// /new-look (public/new-look.html): where everything is in the Zoom app's new
// look (design B, apps/zoom-app/src/b/), with how-tos. The static-page test
// covers analytics, CTAs and the footer; this one covers what can go stale on
// its own: the screenshots, the page's listings, the labels it quotes from the
// app, and the home page FAQ it shares answers with.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const page = readFileSync(path.join(PUBLIC_DIR, 'new-look.html'), 'utf8');
const doc = new DOMParser().parseFromString(page, 'text/html');

// Every word on the new look's panel, so a label renamed there fails here
// rather than leaving the guide pointing at a control that no longer exists.
const B_DIR = path.join(ROOT, 'apps/zoom-app/src/b');
const designB = readdirSync(B_DIR)
  .filter((f) => f.endsWith('.jsx') && !f.includes('.test.'))
  .map((f) => readFileSync(path.join(B_DIR, f), 'utf8'))
  .join('\n')
  .replace(/&amp;/g, '&');

describe('new look guide page', () => {
  it('is canonical at /new-look', () => {
    expect(page).toContain('<link rel="canonical" href="https://www.toastmusters.com/new-look" />');
    expect(page).not.toContain('noindex');
  });

  it('has every screenshot it shows, with its size and alt text', () => {
    const imgs = [...doc.querySelectorAll('main img')];
    expect(imgs.length).toBeGreaterThanOrEqual(7);
    for (const img of imgs) {
      const src = img.getAttribute('src');
      expect(src).toMatch(/^\/zoom\/new-look\/[a-z-]+\.jpg$/);
      expect(existsSync(path.join(PUBLIC_DIR, src)), src).toBe(true);
      expect(img.getAttribute('alt')).toBeTruthy();
      expect(img.getAttribute('width')).toBe('400');
    }
  });

  it('links every table-of-contents entry to a section on the page', () => {
    const anchors = [...doc.querySelectorAll('.nl-toc a')].map((a) => a.getAttribute('href').slice(1));
    expect(anchors.length).toBeGreaterThan(5);
    for (const id of anchors) expect(doc.getElementById(id), id).not.toBeNull();
  });

  it.each([
    'Look & sound',
    'On your video',
    'Camera + timer',
    'Timer only',
    'Full-screen timer',
    'Clear from my video',
    'Cards',
    'Add your own',
    'Between speeches',
    'Timer card',
    'My video',
    'My background',
    'Preview on video',
    'Edit rules',
    'Roles & timing rules',
    'Clear the timer from my video',
    'Take the tour',
    'Back to the old look',
    'Revert to old look',
    'Paste your agenda',
    'Add a speaker',
    'Bulk edit roles',
  ])('quotes "%s", which the new look still shows', (label) => {
    expect(doc.body.textContent).toContain(label);
    expect(designB + read('apps/zoom-app/src/components/OwnBackgroundPicker.jsx') + read('apps/zoom-app/src/components/CardSetsPanel.jsx')).toContain(label);
  });

  it('quotes "Use the new look", which the old look\'s mode menu still shows', () => {
    expect(doc.getElementById('switch').nextElementSibling.textContent).toContain('Use the new look');
    expect(read('apps/zoom-app/src/components/OverlayModeMenu.jsx')).toContain('Use the new look');
  });

  it('is listed where public pages are: sitemap, old-host moves, llms.txt, footers', () => {
    expect(read('scripts/generate-sitemap.mjs')).toContain("path: '/new-look'");
    expect(read('worker/old-web-host.js')).toContain("'/new-look',");
    expect(read('apps/web/public/llms.txt')).toContain('https://www.toastmusters.com/new-look');
    expect(read('apps/web/src/pages/Landing.jsx')).toContain('href="/new-look"');
  });

  // The app's "How-to videos" opens /tutorials, whose videos show the old look.
  it('is where the tutorials page sends new-look users', () => {
    const tutorials = new DOMParser().parseFromString(read('apps/web/public/tutorials.html'), 'text/html');
    const note = tutorials.querySelector('.tut-hero .tut-note');
    expect(note.textContent).toContain('old look');
    expect(note.querySelector('a').getAttribute('href')).toBe('/new-look');
  });
});

// Landing.jsx renders FAQS; index.html carries the same questions twice, as
// FAQPage JSON-LD and as the static page React replaces. Google only honours
// structured data that matches what the page shows, so all three agree.
describe('home page FAQ', () => {
  const landing = read('apps/web/src/pages/Landing.jsx');
  const html = read('apps/web/index.html');
  const block = landing.match(/const FAQS = \[([\s\S]*?)\n\]/)[1];
  const literal = /"((?:[^"\\]|\\.)*)"/.source;
  const qs = [...block.matchAll(new RegExp(`q: ${literal}`, 'g'))].map((m) => JSON.parse(`"${m[1]}"`));
  const as = [...block.matchAll(new RegExp(`a: ${literal}`, 'g'))].map((m) => JSON.parse(`"${m[1]}"`));
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1]))
    .flatMap((b) => b['@graph'] || [b])
    .find((b) => b['@type'] === 'FAQPage').mainEntity;
  const fallback = new DOMParser().parseFromString(html, 'text/html');
  const fallbackQs = [...fallback.querySelectorAll('#root h3')].map((h) => h.textContent);

  it('reads every question in Landing.jsx', () => {
    expect(qs.length).toBeGreaterThanOrEqual(12);
    expect(as).toHaveLength(qs.length);
  });

  it('has the same questions and answers in the JSON-LD, in order', () => {
    expect(ld.map((q) => q.name)).toEqual(qs);
    expect(ld.map((q) => q.acceptedAnswer.text)).toEqual(as);
  });

  it('shows every question in the static fallback too', () => {
    for (const q of qs) expect(fallbackQs, q).toContain(q);
  });

  it('answers where My background went in the new look', () => {
    const i = qs.indexOf('Can I use my own background between speeches?');
    expect(as[i]).toContain('Between speeches');
    expect(as[i]).toContain('My video');
  });
});
