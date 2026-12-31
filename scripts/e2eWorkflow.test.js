// .github/workflows/e2e.yml: the Playwright report is the only way to look at a spec's screenshots.
// It and ci.yml can also be started by hand, for a commit no pull_request run tested.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (name) => readFileSync(path.resolve(__dirname, '../.github/workflows', name), 'utf8');
const workflow = read('e2e.yml');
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

describe.each(['ci.yml', 'e2e.yml'])('%s started by hand', (name) => {
  const yaml = read(name);

  it('has the manual trigger, and still runs on PRs', () => {
    const on = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\nconcurrency:'));
    expect(on).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(on).toMatch(/^ {2}pull_request:\n {4}branches: \[dev, master, next\]$/m);
  });

  it('needs nothing that only a pull_request run has', () => {
    expect(yaml).toMatch(/^ {2}group: \w+-\$\{\{ github\.ref \}\}$/m);
    expect(yaml).not.toContain('github.event.pull_request');
    // Empty in a run by hand, so each needs a fallback.
    expect(yaml.match(/github\.(?:head|base)_ref(?! \|\| )/g) ?? []).toEqual([]);
  });
});
