// Proves the import boundary in eslint.config.js: only the Zoom SDK wrapper
// (apps/zoom-app/src/utils/zoomSdk.js) may import @zoom/appssdk. Each case lints
// a snippet as if it lived at a path in the repo, through the real config.
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';
import { ZOOM_SDK_PACKAGE, ZOOM_SDK_WRAPPER } from '../../eslint.config.js';

const root = path.resolve(import.meta.dirname, '../..');
const eslint = new ESLint({ cwd: root });

async function boundaryMessages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, filePath) });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-imports');
}

const sdkImport = `import zoomSdk from '${ZOOM_SDK_PACKAGE}';\nexport default zoomSdk;\n`;

describe('Zoom SDK import boundary', () => {
  it('names the package in apps/zoom-app/package.json', async () => {
    const { default: pkg } = await import('../../apps/zoom-app/package.json', { with: { type: 'json' } });
    expect(pkg.dependencies).toHaveProperty(ZOOM_SDK_PACKAGE);
  });

  it('lets the wrapper import the SDK', async () => {
    expect(await boundaryMessages(sdkImport, ZOOM_SDK_WRAPPER)).toEqual([]);
  });

  it.each([
    'apps/zoom-app/src/components/LiveTab.jsx',
    'apps/zoom-app/src/utils/other.js',
    'apps/web/src/App.jsx',
    'packages/shared/src/index.js',
  ])('fails %s for importing the SDK, pointing at zoomSdk.js', async (filePath) => {
    const messages = await boundaryMessages(sdkImport, filePath);
    expect(messages).toHaveLength(1);
    expect(messages[0].severity).toBe(2); // error, so `npm run lint` exits 1
    expect(messages[0].message).toContain('zoomSdk.js');
  });

  it('also fails a subpath import of the SDK', async () => {
    const code = `import '${ZOOM_SDK_PACKAGE}/dist/sdk.js';\n`;
    const messages = await boundaryMessages(code, 'apps/zoom-app/src/App.jsx');
    expect(messages).toHaveLength(1);
    expect(messages[0].severity).toBe(2);
    expect(messages[0].message).toContain('zoomSdk.js');
  });

  it('also fails a re-export of the SDK', async () => {
    const code = `export { default as sdk } from '${ZOOM_SDK_PACKAGE}';\n`;
    const messages = await boundaryMessages(code, 'apps/zoom-app/src/utils/sdkProxy.js');
    expect(messages).toHaveLength(1);
    expect(messages[0].severity).toBe(2);
  });

  it('leaves other imports alone', async () => {
    const code = `import React from 'react';\nexport default React;\n`;
    expect(await boundaryMessages(code, 'apps/zoom-app/src/App.jsx')).toEqual([]);
  });
});
