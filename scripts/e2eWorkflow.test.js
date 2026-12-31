// .github/workflows/e2e.yml: the Playwright report is the only way to look at a spec's screenshots.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const workflow = readFileSync(path.resolve(__dirname, '../.github/workflows/e2e.yml'), 'utf8');
const upload = workflow.slice(workflow.indexOf('actions/upload-artifact'));

describe('e2e workflow report upload', () => {
  it('uploads on every run that was not cancelled, not only on failure', () => {
    expect(upload).toContain('if: ${{ !cancelled() }}');
    expect(upload).not.toContain('if: failure()');
  });

  it('does not fail when a job has no performance report', () => {
    expect(upload).toContain('playwright-report-performance/');
    expect(upload).toContain('if-no-files-found: ignore');
  });

  it('keeps the performance report in a folder of its own', () => {
    expect(workflow).toContain('PLAYWRIGHT_HTML_OUTPUT_DIR: playwright-report-performance');
  });
});
