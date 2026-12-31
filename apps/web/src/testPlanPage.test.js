// /test-plan (testPlanPage.js): the reviewers' test plan, built from docs/ZOOM_TEST_PLAN.md.
// Zoom's reviewers can't open the repository, so nothing on the page may send them there.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { testPlanHtml, testPlanPage } from '../testPlanPage.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
const PAGE_URL = 'https://www.toastmusters.com/test-plan';

describe('reviewer test plan page', () => {
  const plan = read('docs/ZOOM_TEST_PLAN.md');
  const doc = parse(testPlanHtml());

  it('shows every step of the plan, in order', () => {
    const headings = plan.replace(/^ *```[\s\S]*?^ *```/gm, '').match(/^#{2,3} .+$/gm).map((h) => h.replace(/^#+ /, '').replace(/`/g, ''));
    expect(headings.length).toBeGreaterThan(15);
    expect([...doc.querySelectorAll('article h2, article h3')].map((h) => h.textContent)).toEqual(headings);
  });

  it('links only to addresses that open without the repository', () => {
    const hrefs = [...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs.filter((href) => !/^(https:\/\/|\/[a-z-]*$)/.test(href) || href.includes('github.com'))).toEqual([]);
  });

  it('names no file of the repository, which reviewers cannot open', () => {
    const text = doc.querySelector('article').textContent;
    expect(text.match(/[\w./-]+\.(?:md|jsx?|mjs|ya?ml)\b|\b(?:packages|worker|apps|docs|e2e|scripts)\/[\w./-]+/g) ?? []).toEqual([]);
  });

  it('stays out of search results', () => {
    expect(doc.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex, nofollow');
    expect(read('scripts/generate-sitemap.mjs')).not.toContain('/test-plan');
  });

  it('shows a placeholder such as <date> as written, never as a tag', () => {
    const body = parse(testPlanHtml('# Plan\n\nEnds on <date>.\n\n<script>alert(1)</script>\n')).querySelector('article');
    expect(body.textContent).toContain('Ends on <date>.');
    expect(body.querySelector('script')).toBeNull();
  });

  it('is in the build as /test-plan, outside /zoom, which the Worker serves as the Zoom app', () => {
    const emitted = [];
    testPlanPage().generateBundle.call({ emitFile: (file) => emitted.push(file) });
    expect(emitted).toEqual([{ type: 'asset', fileName: 'test-plan.html', source: testPlanHtml() }]);
  });

  it('is the address the release notes give reviewers', () => {
    expect(read('docs/ZOOM_RELEASE_NOTES.md')).toContain(`Test plan: ${PAGE_URL}`);
    for (const file of ['docs/ZOOM_RELEASE_NOTES.md', 'docs/ZOOM_SUBMISSION_2026-12.md']) {
      expect(read(file)).not.toMatch(/github\.com\/SimplicityApp/);
    }
  });
});
