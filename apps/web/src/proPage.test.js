// /pro (public/pro.html): what Pro adds, public since Pro launched. The
// static-page test covers analytics, CTAs and the About link; this one covers
// that search engines may list the page, and that it is listed where the other
// public pages are.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const pages = readdirSync(PUBLIC_DIR).filter((f) => f.endsWith('.html'));

describe('Pro page', () => {
  it('is canonical at /pro, and search engines may list it', () => {
    const page = readFileSync(path.join(PUBLIC_DIR, 'pro.html'), 'utf8');
    expect(page).toContain('<link rel="canonical" href="https://www.toastmusters.com/pro" />');
    expect(page).not.toMatch(/name="robots"/);
  });

  it('is listed where public pages are: sitemap, old-host moves, llms.txt, home page', () => {
    expect(read('scripts/generate-sitemap.mjs')).toContain("path: '/pro'");
    expect(read('apps/web/public/sitemap.xml')).toContain('<loc>https://www.toastmusters.com/pro</loc>');
    expect(read('worker/old-web-host.js')).toContain("'/pro',");
    expect(read('apps/web/public/llms.txt')).toContain('(https://www.toastmusters.com/pro)');
    expect(read('apps/web/src/pages/Landing.jsx')).toContain('href="/pro"');
  });

  it.each(pages)('%s links to it in its footer', (file) => {
    const footer = readFileSync(path.join(PUBLIC_DIR, file), 'utf8').split('<footer')[1] || '';
    expect(footer).toContain('<a href="/pro">Timer Pro</a>');
  });
});
